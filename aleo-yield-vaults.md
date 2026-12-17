# ShieldVault

*Design draft · 17 December 2026 · Native ALEO staking*

Depositors pool public ALEO, receive ARC-22 shares and redeem them for ALEO. The first release earns staking rewards across approved validators. It keeps a cash buffer for immediate withdrawals and queues requests that need stake to unbond.

## Three pluggable interfaces

| Interface | Responsibility | First implementation |
| --- | --- | --- |
| `IVault` | Hold cash, price and issue shares, process withdrawals and enforce allocation limits. | One ALEO vault with one share program and one withdrawal queue. |
| `IStrategy` | Accept ALEO, report its value, start withdrawals and return settled ALEO to the vault. | One instance of the same staking program per validator. |
| `IAllocationPolicy` | Set target weights across approved strategy instances. | A passive policy with weights fixed at deployment. |

The vault checks the policy’s targets and moves funds. Each strategy handles the calls to its underlying program. Adding a strategy leaves the depositor interface and share accounting unchanged.

The following Leo sketches omit imports and supporting types. They describe the proposed interfaces and have not been compiled.

### IVault

```leo
interface IVault {
    fn deposit(public assets: u128, public shares_out: u128) -> Final;
    fn withdraw_immediate(public shares: u128, public assets_out: u128) -> Final;
    fn request_withdraw(public shares: u128, public min_assets: u128,
                        public request_id: field) -> Final;
    fn cancel_withdraw(public request_id: field) -> Final;
    fn claim_withdraw(public request_id: field, public assets: u128) -> Final;

    mapping vault_state: bool => VaultState;
    mapping withdrawals: field => Withdrawal;
}
```

The vault is the only program authorized to mint and burn shares. Depositors approve public share transfers into escrow. Bind user operations to the signer and reject unapproved intermediaries.

### IStrategy

```leo
interface IStrategy {
    fn deposit(public assets: u128) -> Final;
    fn withdraw(public assets: u128) -> Final;
    fn claim_withdraw(public assets: u128) -> Final;
    fn update_valuation() -> Final;

    mapping state: bool => StrategyState;
}

struct StrategyState {
    total_assets: u128,
    liquid_assets: u128,
    pending_withdrawal: u128,
    estimated_net_apy_bps: i64,
    valuation_height: u32,
    yield_height: u32,
}
```

The vault keeps a bounded registry of approved strategy program IDs, addresses, assets and exposure caps. Each instance serves one vault and accepts capital operations only from that vault as immediate caller. Anyone can trigger a valuation derived from verified state. A matching interface alone never authorizes a transfer.

The vault reads `IStrategy@(id)::state.get(true)` for each registered instance. `total_assets` includes all assets still held by the strategy. `liquid_assets` is the portion available to return, and `pending_withdrawal` is the amount the vault has requested but has yet to receive. Neither adds to total assets. The passive policy ignores the two yield fields. Yield estimates never affect share price.

### IAllocationPolicy

```leo
interface IAllocationPolicy {
    fn update_targets(public proposal: AllocationPlan) -> Final;
    mapping targets: field => AllocationTarget;
}

struct AllocationTarget {
    weight_bps: u16,
    plan_id: field,
    valid_until: u32,
}
```

Each target is keyed by strategy ID. A plan contains the full set of targets, a common ID and an expiry height. The vault pins the policy program. Anyone may trigger a refresh through the vault. The policy accepts `update_targets` only from the vault and verifies the weights, plan ID and expiry against its preset rules. The vault independently enforces its registry, caps and a total weight of at most 10,000 basis points.

Apply weights to shareholder NAV after setting aside the operating buffer. For example, two 50% targets on 90,000 deployable ALEO give each instance a target of 45,000 ALEO. A single instance can have a 100% target. The vault keeps any unallocated balance in cash.

- **New deposits** first cover queued withdrawals and replenish the buffer. Allocate remaining cash to the largest eligible shortfall, up to the target and the instance cap. Leave cash idle if the target cannot be funded within the staking limits.
- **Withdrawals** use unreserved cash first, then draw from overweight instances before the others. Recalculate the shortfall after each request.
- **Between cash flows**, the vault leaves stake in place. Changes in yield or weight drift alone never trigger an unbond. There is no manager override. An expired plan blocks new allocations while withdrawals and settlement continue.

## Share price

Net asset value (NAV) is the ALEO backing outstanding shares. Refresh every strategy’s valuation against current holdings before pricing, including instances being retired. Read the vault’s public cash, strategy totals and share supply before the operation. Escrowed shares remain in supply until burned.

```text
shareholder NAV = vault cash + sum(strategy total_assets) − reserved payouts
deposit shares  = floor(ALEO deposited × share supply / shareholder NAV)
redemption      = floor(shares redeemed × shareholder NAV / share supply)
free cash       = max(0, vault cash − reserved payouts − operating buffer)
```

Use integer microcredits, equal share precision, checked wide intermediates and checked conversion to `u64` for native calls. Seed at one share per ALEO. The proposed default locks shares matching the minimum seed and any ALEO received before initialization.

Reject zero outputs. Pause pricing if any strategy cannot be reconciled, shares have zero backing or vault cash falls below reserved payouts. Preserve funded claims during a pricing pause. Keep a retiring strategy in NAV until it has returned all assets and cleared every pending withdrawal.

## Deposits and withdrawals

The vault exposes the depositor operations in `IVault` and a separate keeper operation to fund queued withdrawals. Anyone can act as a keeper. The vault verifies the queue order, amounts and destinations in finalization.

| Vault operation | Effect |
| --- | --- |
| `deposit(assets, shares_out)` | Transfer the signer’s public ALEO to the vault and mint the quoted shares to that signer atomically. Deposits can pool until the vault meets the native staking minimum. |
| `withdraw_immediate(shares, assets_out)` | Burn the signer’s authorized shares and pay the signer atomically. Require sufficient free cash and no older eligible request. |
| `request_withdraw(shares, min_assets, request_id)` | Escrow the approved shares. Record a unique ID, owner, share amount, minimum payout and queue order. |
| `cancel_withdraw(request_id)` | Return pending or deferred shares to the owner. An unbond already in progress continues. |
| `fund_withdrawal(request_id, shares)` | Check the supplied burn amount against the oldest eligible request, price the shares, burn them from escrow and reserve the full payout in one transaction. |
| `claim_withdraw(request_id, assets)` | Pay the recorded owner exactly the reserved amount, reduce the reserve and mark the claim paid atomically. |

**When the price becomes final.** For deposits and immediate withdrawals, the client supplies the exact output because the token call is prepared before finalization. The vault recomputes the quote in finalization and rejects a mismatch. Rewards can change the quote while a proof is being generated. Test how often this happens before relying on exact quotes.

For queued withdrawals, the share amount is already known. The vault can compute and store the payout at funding because the ALEO transfer happens later. The owner participates in rewards until funding. After funding, the payout is fixed and the owner can claim it once.

Process whole requests in order. If the current payout is zero or below the owner’s minimum, a keeper can prove that condition and defer the request so the queue can advance. The owner can cancel or requeue the same escrowed shares at the tail. An eligible request that lacks cash keeps its place.

## Native staking through IStrategy

Aleo permits one validator per delegator address at a time. Each staking instance uses its own program address as both delegator and registered withdrawal address. This lets it initiate an unbond and return the proceeds through the same interface another strategy would use. Depositors never have to delegate individually.

| Method | Staking behavior |
| --- | --- |
| `deposit(assets)` | The vault transfers ALEO to the instance, then the instance calls `credits.aleo/bond_public(validator, strategy, assets)`. Execute both in order in one atomic transaction. Check the configured validator and native minimums. |
| `update_valuation()` | Read the instance’s live `account`, `bonded` and `unbonding` entries. Sum their balances once. Check the validator and registered withdrawal address while applicable. The bonded balance includes rewards after commission. |
| `withdraw(assets)` | Record the requested amount once and call `credits.aleo/unbond_public(strategy, assets)` when bonded funds are needed. Track the actual native release and maturity separately. |
| `claim_withdraw(assets)` | Transfer available public ALEO to the pinned vault. Reduce the pending amount by the confirmed payment in the same transaction. Only the vault can then reserve that cash for a depositor. |

The initial bond requires at least 10,000 ALEO per instance. Top-ups require at least 1 ALEO. Check that the validator is in the committee and eligible for rewards, and accepts new delegations on first bond. In the referenced source, validators above 25% of committee stake receive no staking rewards for their delegators.

### Settling a queued withdrawal

1. A keeper advances the oldest eligible request through the vault. Check the current payout and minimum. Subtract unreserved vault cash and each strategy’s `pending_withdrawal` once. The unbonding stake backs that pending amount. If a shortfall remains, request up to that shortfall plus the operating buffer, capped at recoverable assets. Only one withdrawal can be outstanding per instance.
2. The staking instance reads the native `unbonding` amount and height. The delay is 360 blocks in the referenced source. Another unbond for that address resets the height. Reconcile validator-forced exits before requesting more. Other instances have independent maturities.
3. At maturity anyone can call `credits.aleo/claim_unbond_public(strategy)`. This credits the **strategy**. If a third party already claimed, use the updated cash balance. The vault calls `IStrategy.claim_withdraw` to receive the requested amount. Partial returns reduce the amount still due. Surplus from a forced exit can be swept only to the vault and is accounted for separately.
4. Once unreserved **vault cash** covers the repriced payout, recheck the minimum, burn the escrowed shares and reserve the payout. Queued requests can use the operating buffer. A cancellation or new deposit can make a return unnecessary. Any resulting surplus remains shareholder property.

## Worked withdrawal

The vault has 100,000 shares outstanding, 10,000 ALEO in cash, 90,000 ALEO bonded across A (50,000) and B (40,000), and a 2,000 ALEO operating buffer. A depositor queues 18,000 shares with a minimum of 18,000 ALEO. The vault requests 10,000 ALEO from staking strategy A to cover the 8,000 ALEO cash shortfall and restore the buffer.

The table sums the bonded and unbonding balances across both strategies. During the wait, their remaining stake earns 100 ALEO after commission. Each share now has 1.001 ALEO of backing. The depositor receives **18,018 ALEO** because the shares were still in escrow when the rewards arrived.

| Stage | Vault cash | Strategy cash | Bonded | Unbonding | Reserved | Shares | Shareholder NAV |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Request queued | 10,000 | 0 | 90,000 | 0 | 0 | 100,000 | 100,000 |
| A unbonds | 10,000 | 0 | 80,000 | 10,000 | 0 | 100,000 | 100,000 |
| Rewards credited | 10,000 | 0 | 80,100 | 10,000 | 0 | 100,000 | 100,100 |
| Native stake claimed | 10,000 | 10,000 | 80,100 | 0 | 0 | 100,000 | 100,100 |
| A pays the vault | 20,000 | 0 | 80,100 | 0 | 0 | 100,000 | 100,100 |
| Shares burned and payout reserved | 20,000 | 0 | 80,100 | 0 | 18,018 | 82,000 | 82,082 |
| Depositor paid | 1,982 | 0 | 80,100 | 0 | 0 | 82,000 | 82,082 |

The remaining shares still have 1.001 ALEO of backing each. New deposits replenish the 18 ALEO buffer shortfall before the vault bonds more.

## Future public liquidity provision

If `shield_swap.aleo` adds public LP functions that let a program control a position and receive withdrawals, a new `IStrategy` implementation could use them. It would handle minting, changing liquidity, collecting fees, valuing both tokens and returning ALEO. The vault would still price shares from `total_assets` and request cash through `withdraw` and `claim_withdraw`.

Before enabling that strategy, verify that it can exit without an external signer, value its holdings in ALEO and settle withdrawals under enforceable price limits. The first release registers only staking instances.

## Decisions before launch

- Set the registry size, approved staking instances, validators, fixed weights and caps. Define how to retire an instance if its validator becomes ineligible.
- Set the operating buffer, locked seed and minimum deposit. Test whether deposits and immediate withdrawals can settle reliably while rewards accrue.
- Select the ARC-22 implementation. Verify mint, burn, allowance, freeze and recovery behavior, including how a blocked account affects the queue. Define who can pause and resume pricing.

## Acceptance checks

- A stale quote, unauthorized caller or failed transfer cannot change share supply or vault balances.
- A keeper cannot change weights, substitute a strategy, redirect funds, bond reserved cash or bypass an eligible withdrawal. A change in rewards alone cannot trigger an unbond.
- An expired plan blocks new deposits into strategies. It cannot block returns to the vault or payment of funded claims.
- A 3,000 ALEO unbond from a 12,000 ALEO bond moves all 12,000 into unbonding. Only 3,000 is pending. The excess 9,000 stays in strategy value until returned to the vault.
- An unbond from B leaves A’s maturity unchanged. A forced exit, third-party claim or cancellation leaves each microcredit counted once.
- Deferred requests cannot block the queue. Escrowed shares cannot be spent twice. Funded claims survive a pricing pause and cannot be cancelled or paid twice.

## Technical references

The operations above describe proposed behavior. The draft has not been compiled or tested on a network. Native rules refer to snarkVM revision `63c6f99`.

- [Aleo staking guide](https://docs.aleo.org/participate/staking/) and [native bond, unbond and claim functions](https://github.com/ProvableHQ/snarkVM/blob/63c6f99f105aeac0aba9f198043206a740e8a7ff/synthesizer/program/src/resources/credits.aleo#L295-L738).
- [Delegator reward calculation](https://github.com/ProvableHQ/snarkVM/blob/63c6f99f105aeac0aba9f198043206a740e8a7ff/synthesizer/src/vm/helpers/rewards.rs#L28-L157) and [bonded state updates](https://github.com/ProvableHQ/snarkVM/blob/63c6f99f105aeac0aba9f198043206a740e8a7ff/synthesizer/src/vm/finalize.rs#L1852-L1871).
- [Leo interfaces and dynamic mapping reads](https://docs.leo-lang.org/language/programs_in_practice/interfaces), [Leo finalization](https://docs.aleo.org/build/leo/documentation/guides/finalization/) and [ARC-22 token proposal](https://github.com/aleo-labs-protocol/ARCs/discussions/125).
