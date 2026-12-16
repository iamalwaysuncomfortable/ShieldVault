# Aleo yield vaults

*Design draft · 16 December 2026 · Native staking and Shield Swap liquidity*

A depositor puts ALEO into one vault, receives ARC-22 shares and can redeem them for ALEO. An allocation policy decides how much capital each strategy should manage. Each strategy handles the transactions, records and settlement rules of its instrument.

**Share the accounting interface.** Every strategy accounts for capital and returns it to the vault. Strategies that manage positions also expose a common position ledger. Keep opening, rebalancing, collecting and closing specific to the instrument because their inputs, outputs and signers differ.

**LP custody remains open.** Shield Swap stays unchanged. Its current position owner must sign to manage the position, and its withdrawal address receives private records. An external account therefore controls part of the withdrawal process. The proposed default is zero LP allocation until the custody and recovery model is accepted.

[Architecture](#1-architecture) · [Shares and withdrawals](#2-vault-and-share-lifecycle) · [Strategy contract](#3-the-common-strategy-contract) · [Allocation policy](#4-allocation-policy-and-rebalancing) · [Staking](#5-native-aleo-staking) · [Shield Swap](#6-managed-shield-swap-liquidity) · [Example](#7-worked-withdrawal) · [Decisions](#8-decisions-and-acceptance-checks)

## 1. Architecture

The vault has two independent management choices. A manager can choose portfolio weights, or a rule can calculate them. Separately, a strategy may need an operator to execute trades. A rules-based vault can allocate to both native staking and an actively managed LP strategy.

| Component | Decision or responsibility | Authority |
| --- | --- | --- |
| `IVault` | Price shares, hold idle ALEO, queue withdrawals and pay claims | Depositors authorize their own deposits and redemptions |
| `IAllocationPolicy` | Publish target weights from approved inputs | A designated allocator or a deterministic rule |
| `IStrategy` | Accept capital, unwind exposure, return ALEO and report value | Only the configured vault can move capital through the common interface |
| `IPositionStrategy` | Associate a logical position with its current instrument identifier and value | A strategy verifies and updates its own ledger |
| `IManagedStrategy` | Identify the operator allowed to use strategy-specific functions | Governance can rotate the registered operator |
| Keeper | Submit transactions that advance a permitted action | The program checks the action regardless of who submits it |

A keeper can be an independent bot. An automated policy still needs someone to submit transactions. A keeper has no general right to spend a manager’s private records.

```text
Depositor  ── ALEO / ARC-22 shares ──  Vault
                                         │
                       reads targets  ───┤───  Allocation policy
                                         │
                       ┌─────────────────┴─────────────────┐
                  Staking strategy                    LP strategy
                       │                                   │
                  credits.aleo                     Manager + custodian
                                                           │
                                                  Shield Swap routers
```

**Agreed constraints.** Use a separate allocation policy, support both management modes, issue ARC-22 shares and leave Shield Swap unchanged. The first two instruments are staking and LP. The design leaves room for a futures strategy without specifying its margin or liquidation rules.

**Proposed defaults.** Use ALEO as the accounting and redemption asset, public vault cash flows, one vault per strategy instance and one outstanding unwind per strategy. These choices keep balances attributable and make the first implementation easier to reconcile. Private entry and redemption paths would need their own record and compliance flows.

## 2. Vault and share lifecycle

All code blocks with Leo syntax are interface sketches. They specify the proposed behavior, omit imports and supporting type declarations, and have not been compiled. Amounts are integer base units. Native credits use microcredits with checked conversion to `u64` at the credits boundary.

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

The client quotes exact mint and payment amounts before proving. The vault recalculates them from authoritative pre-operation state in finalization and rejects mismatches. This matters in Leo because a value discovered in finalization cannot be sent back into an earlier token call. A rejected quote cannot mint, burn or transfer vault assets. Network fees may still apply.

### Pricing

Net asset value (NAV) measures what backs the outstanding shares. Let `S` be their supply, including shares in escrow. Each strategy reports its **entire** net value in ALEO, including any cash it still holds. A funded claim is a liability to a former shareholder.

```text
shareholder NAV = vault cash + sum(strategy net values) - funded claims
deposit shares  = floor(assets in × S / shareholder NAV)
redemption      = floor(shares in × shareholder NAV / S)
```

Use the balances before the deposit or redemption. Use checked, wide intermediate arithmetic and reject zero-output transactions. The proposal assumes equal share and asset precision, a controlled one-for-one seed at zero supply and a minimum seed that remains locked. Reconcile unsolicited balances before seeding. Free vault cash equals public vault cash less funded claims and the operating buffer, floored at zero. Stop normal pricing if supply is positive and NAV is zero, or a material position cannot be valued.

### User operations

| Operation | What changes | What can make it wait or fail |
| --- | --- | --- |
| `deposit` | Transfer the signer’s public credits into the vault and mint the quoted shares to that signer atomically. | Stale NAV, failed transfer, compliance check or changed quote. |
| `withdraw_immediate` | Take the signer’s authorized shares, burn them and pay the signer from free vault cash in the same transaction. | Insufficient free cash or an older eligible request. The user can explicitly join the queue. |
| `request_withdraw` | Escrow the approved shares and bind a unique request ID to the owner, share amount, minimum payout and queue sequence. | Duplicate ID, insufficient allowance or insufficient shares. |
| `cancel_withdraw` | Return the escrowed shares to their owner while the request is pending or deferred. | Already funded, claimed or cancelled. |
| `claim_withdraw` | Pay the recorded owner exactly the reserved amount and consume the claim once. | Unfunded, already paid, wrong amount or wrong claimant. |

Bind the direct user entry points to the signer and reject calls through an unapproved intermediary. The proposed share program grants the vault tightly scoped mint and burn authority. Use explicit user authorization to move public shares into escrow. Burn from escrow. Validate the selected ARC-22 program’s issuance, approval, freeze and compliance behavior before relying on these calls. Never allow an operator to choose an arbitrary share owner or payout recipient.

### When a queued redemption becomes fixed

A keeper calls `fund_withdrawal(request_id, assets)` on the vault. It verifies the oldest eligible request, current share price, minimum payout and available cash. It burns the escrowed shares and reserves the exact payout together. Pending shares participate in gains and losses until this step. Funded claims no longer do.

```text
Pending ── fund and burn ──> Funded ── pay once ──> Claimed
   ├────── cancel ─────────> Cancelled
   └────── below minimum ──> Deferred ── requeue or cancel
```

Process whole requests in order. Treat the operating buffer as a target that can fall for a queued redemption once all investments have been unwound. Funded claims remain reserved. If a head request misses its minimum, a keeper can verify that condition, mark it deferred and advance the queue one entry. The owner may cancel or requeue the same escrowed shares at the tail. If the oldest eligible request lacks cash, prioritize raising cash for it before deploying more. A funded claim remains payable even when new valuations are paused.

## 3. The common strategy contract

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

`state[true]` describes one strategy instance. `liquid_assets` is the portion of total assets already available to transfer. `pending_withdrawal` is the outstanding amount requested by the vault. Neither is added to total assets. Record the requested amount separately from the actual size of an unbond. Reject overlapping unwind requests while a balance remains due.

| Method | Native staking | Managed LP |
| --- | --- | --- |
| `deposit` | The vault funds the strategy’s public balance, then the strategy bonds the amount. | The vault funds the strategy’s public balance. Capital remains idle until deployed under the manager’s mandate. |
| `withdraw` | Record the vault’s requested return and begin an unbond. Track the actual amount unbonded separately. | Record the requested return, block conflicting deployments and let the manager unwind positions. |
| `claim_withdraw` | Forward available public ALEO after maturity and native claim. | Forward public ALEO received after collection, conversion and return by the custodian. |
| `update_valuation` | Reconcile public cash, bonded stake and unbonding stake. | Reconcile registered positions, fees, public cash and substantiated private inventory. |

**Funding and settlement.** The vault initiates the public transfer and strategy call together. Run the transfer before the strategy’s deposit finalizer. Bind both to the same approved program, address and amount. A claim can return part of a pending amount. Verify cash actually received, reduce the pending amount by that payment and update both ledgers atomically. Reconcile any realized shortfall explicitly before closing a request.

**Authority.** The strategy authenticates the vault as immediate caller for capital operations. The vault allowlists strategy IDs, associated addresses, asset and policy. A matching Leo interface alone does not establish trust. Anyone may trigger a refresh if the strategy derives its inputs from verified state. Private inventory requires the additional evidence described in section 6.

**Why no generic operation queue?** The vault already tracks individual withdrawals. A strategy exposes the aggregate amount it owes back. If an instrument needs multiple concurrent unwinds with different maturities, it can track those internally. A full exit sets the target to zero, blocks new deployment and drains the remaining assets across as many calls as required.

## 4. Allocation policy and rebalancing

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

For the first two strategies, `AllocationPlan` has fixed slots for staking and LP, a plan ID, report heights and an expiry. Weights are fractions of shareholder NAV. Their sum cannot exceed 10,000 basis points. The remainder stays in cash. The vault maintains independent limits so a policy cannot raise its own caps.

- **Managed allocation.** An authorized allocator submits weights. Policy and vault enforce the configured limits.
- **Automated allocation.** Anyone submits candidate weights. The policy recomputes the approved rule from the same reports in finalization and rejects a mismatch.

Make the two management modes discoverable through their Leo entry points. Both implement the same settlement operations. Each forwards an authorized plan to its pinned policy, which accepts updates only from that vault.

```leo
interface IVaultOperations: IVault {
    fn allocate_to(public strategy: field, public assets: u128, public plan_id: field) -> Final;
    fn withdraw_from(public strategy: field, public assets: u128, public plan_id: field) -> Final;
    fn raise_cash(public request_id: field, public strategy: field, public assets: u128) -> Final;
    fn collect_from(public strategy: field, public assets: u128) -> Final;
    fn fund_withdrawal(public request_id: field, public assets: u128) -> Final;
}

interface IManagedVault: IVaultOperations {
    fn submit_targets(public proposal: AllocationPlan) -> Final;
}

interface IAutomatedVault: IVaultOperations {
    fn check_yields(public proposal: AllocationPlan) -> Final;
}
```

`submit_targets` authenticates the allocator. `check_yields` accepts an untrusted candidate and requires the policy to verify the result. The vault publishes its mode and configured program IDs for clients.

### How the policy compares yields

Use two separate inputs. NAV measures what shareholders own today. Rank strategies by expected net return over the same horizon. Use signed integers in basis points so losses are representable. The forecast never enters the share price.

| Strategy | Estimate | Important adjustments |
| --- | --- | --- |
| Staking | Reward growth after removing contributions and withdrawals | Validator commission, expected idle time and unbonding delay |
| LP | Range-specific fee income and expected change in inventory value, expressed in ALEO | Time in range, inventory risk, conversion costs, slippage and management costs |

For a first automated policy, reserve the cash buffer, satisfy withdrawal needs, then allocate eligible capital in descending order of expected net return up to each cap. Leave residual capital idle if expected returns are negative or the next allocation is infeasible. Move capital only when the expected benefit over the holding period exceeds switching costs and a configured margin. Enforce a minimum interval between discretionary changes. This rule does not guarantee a maximum realized return.

### Execution

1. Refresh the relevant valuations and yield inputs. Reject stale valuations for share pricing. A stale yield estimate alone blocks new allocation to that strategy. An older forecast cannot be made current by refreshing NAV.
2. Publish one consistent, expiring target plan. Check the sum of weights, minimum reserve, per-strategy caps and allowed pools or validators.
3. A keeper submits one bounded action at a time, such as `withdraw_from(strategy, amount, plan_id)` or `allocate_to(strategy, amount, plan_id)`. The vault validates the current gap, remaining cash and pending actions on each call. For example, a 60% staking target on 100,000 ALEO implies 60,000 ALEO of stake. If staking holds 70,000 and 6,000 is already being recalled, the remaining reduction is 4,000. With one unwind at a time, wait for settlement and recalculate before requesting more.
4. Reconcile returned funds before deploying them elsewhere. Use `collect_from` to forward a matured return even when the initiating plan has expired. A new plan cannot erase unsettled withdrawals.

**Withdrawal priority.** An eligible redemption can trigger `raise_cash` without an active allocation plan. The vault checks the queue head, current entitlement and a configured unwind order. Cap the request at the smaller of the strategy’s recoverable value and the shortfall after free cash and outstanding recalls. Record each recall once. A cancellation or a changed quote leaves any eventual surplus as managed cash. Never grant this path authority to deploy funds or change the return address.

A Leo finalizer may read `IStrategy@(id)::state.get(true)`. The entry function prepares the chosen external call before finalization. The finalizer checks its bounds and runs its `Final`. A keeper must submit each subsequent transaction.

## 5. Native ALEO staking

Use the staking strategy’s program address as both delegator and registered withdrawal address. This lets the strategy request an unbond and receive the public payout. The vault can then pull settled capital through the common interface. A separate validator allocation requires another delegator address.

1. **Bond.** Call `credits.aleo/bond_public` from the funded strategy. Check the configured validator, available cash and the 10,000 ALEO minimum initial delegation. Accumulate small deposits as vault cash until they can be deployed.
2. **Unbond.** Call `unbond_public` and read the resulting `unbonding` entry. A partial exit leaving less than 10,000 ALEO bonded triggers a full exit. Only the amount requested by the vault counts as pending. If a request for 3,000 ALEO forces a 12,000 ALEO unbond, the remaining 9,000 stays in strategy NAV as unbonding stake and then as public cash.
3. **Collect.** Anyone may call `claim_unbond_public` after the recorded maturity. The payout goes to the registered withdrawal address. If another account already claimed it, reconcile the public balance instead of calling claim a second time.
4. **Return.** The vault calls the strategy’s `claim_withdraw` for the outstanding request. The strategy sends public ALEO to the configured vault. Only then can the vault reserve the funds for users. A staking-specific `sweep_idle` can return excess public cash to the same vault once the pending request clears. It reconciles the transfer separately from the requested amount.

The native unbonding interval in the referenced program is 360 blocks. Additional unbonds for the same staker aggregate and reset the maturity height. Batch requests and use the recorded height. A validator can also force an unbond, so refresh native state before making new commitments.

```text
staking NAV = public strategy cash + bonded microcredits + unbonding microcredits
```

Unbonding alone leaves total value unchanged. A claim moves value from unbonding into public cash. A transfer to the vault reduces strategy value by exactly the amount the vault receives.

## 6. Managed Shield Swap liquidity

### What belongs in a Leo interface?

The common abstraction is a position ledger. A logical ID stays stable across range changes, while the underlying Shield Swap token ID can change. The operator must separately retain the latest spendable record.

```leo
interface IPositionStrategy: IStrategy {
    mapping positions: field => PositionState;
    fn update_position(public position_id: field) -> Final;
}

struct PositionState {
    instrument_id: field,
    value_in_base: u128,
    valued_at: u32,
    active: bool,
}

interface IManagedStrategy {
    mapping manager: bool => address;
    fn set_manager(public new_manager: address) -> Final;
}
```

The LP strategy composes `IPositionStrategy + IManagedStrategy`. Protect `set_manager` with governance authorization. Require a bounded registry of active logical IDs so a report can prove which positions it includes. Reject a token ID already assigned to another live position. A refresh reads the registered ID and checks the expected pool, range and authoritative position data. The public token ID does not prove entitlement to proceeds. Publishing the registry also exposes the link between the strategy and each registered position.

**Expose the position lifecycle in the manager SDK.** Give each supported route its real Leo signature. Introduce a shared `ILiquidityStrategy` only when two implementations need the same inputs, outputs and proof layout, or a specific caller needs dynamic dispatch across them. The vault never has to supply an NFT.

| Manager action | Existing Shield Swap operation | Required result |
| --- | --- | --- |
| `open_position` | Mint with two asset records, owner and withdrawal addresses, range, limits and proofs. Use the LP router for wrapped assets. | Register the new token ID and verified mandate. Save the NFT and reconcile change records. |
| `increase_position` | Supply the latest NFT and additional inventory. | Retain the replacement NFT with the same token ID. Account for any unused amounts credited as owed. |
| `rebalance_position` | Use the authorized rebalance router with the funding variant required by the quote. | Replace the entire position in the same pool. Bind the successor ID to the logical ID, preserve owner and withdrawal address, and reconcile refunds. |
| `decrease_position` | Call `decrease_liquidity` with liquidity and minimum token amounts. | Update the NFT. Removed principal becomes owed inside the position. No cash has returned. |
| `collect` | Request collectible amounts and supply owner and withdrawal proofs. Unwrap through the LP router where required. | The immutable withdrawal account receives private records. Track both assets until conversion and return. |
| `close_position` | Remove remaining liquidity, collect until both owed balances are zero, then burn the empty NFT. | Retire the token ID. Keep any collected inventory in the ledger until settled. |

Even within one pool family, `rebalance_wrapped_wrapped_none`, `_one` and `_both` accept different numbers of funding records. A `dyn record` permits different record types in a given slot. It cannot change the number of inputs or outputs. A single `close_position(id)` would also hide a sequence that can span transactions.

### Custody and the return to ALEO

The proposed managed model separates the **operator** who owns and spends the NFT from the **custodian** who receives private withdrawals and returns public ALEO. Aleo program addresses have no private key. Assigning either private-record role to a program would strand those records. The roles may share an organization, but their signing and recovery duties must be explicit.

1. The vault transfers approved capital into the LP strategy’s public account. It is still cash.
2. Under an approved budget, the strategy releases funds to the designated inventory account. That account sources the other token and prepares private records. It can sign the initial mint and name the operator as NFT owner. For increases and funded rebalances the NFT owner must also control the funding records. The custodian hands the operator only that operation’s approved inventory. Reconcile the transfer, change, fees and remaining records. Disable funded routes if this handoff is unacceptable.
3. Verify the pool, spending limits, NFT owner and immutable withdrawal destination when opening through a strategy-controlled entry. Track the accepted transaction and successor records. Reconcile any direct AMM activity before accepting a fresh valuation.
4. On withdrawal, the operator decreases and collects. The custodian converts the non-ALEO asset under explicit price and slippage limits, then transfers the proceeds into the strategy’s public balance. The strategy forwards confirmed funds to the vault.

**Trust boundary.** The operator can bypass strategy entry points by using Shield Swap directly and can withhold an exit. A fixed withdrawal address limits where collections go, but cannot compel the custodian to remit them. Rotating the registered manager does not rotate an existing NFT’s owner or its withdrawal address. Losing the required signing keys can strand assets. The vault cannot force recovery through its interface.

### Valuation and reconciliation

Value the live liquidity at its current token composition. Add each token’s `tokens_owed` and fee growth accrued since its last checkpoint. Convert both amounts into ALEO using validated prices. Add strategy cash and separately reconciled inventory, less outstanding liabilities and conversion costs. Exclude amounts already counted in the position. The pool’s time-weighted price is a historical observation and needs liquidity, freshness and independent deviation checks.

Public mappings expose position economics. They do not establish control of private inventory. Require a verified mint or successor link and a time-bounded, attributable inventory report for off-program balances. A signed report carries custodian trust.

**Intervening activity.** For each price-sensitive action, re-read the bounded list of registered positions in finalization. Compare the live token ID, pool, range, liquidity, owed amounts, fee checkpoints and freeze status against the accepted snapshot. Revalue market changes from current validated inputs. A direct collect can change owed balances before a report expires. A direct rebalance can remove the tracked ID. Either invalidates the snapshot and requires fresh reconciliation. Changes solely between private accounts may be invisible until the next attestation. The custodian bears reporting responsibility and shareholders retain that risk.

If evidence expires, a successor is missing, or amounts fail to reconcile, halt new LP funding and NAV-dependent pricing. Preserve funded claims and allow recovery transactions. An unresolved loss requires an explicit valuation decision before pricing resumes.

## 7. Worked withdrawal

Assume 100,000 shares, 10,000 ALEO in vault cash, 60,000 in staking and 30,000 in LP. There are no fees, gains, losses or prior claims in this example. Each share is worth 1 ALEO.

A user requests redemption of 18,000 shares. The vault escrows the shares. With a 2,000 ALEO operating buffer, it has 8,000 in free cash and requests the remaining 10,000 from staking.

| Stage | Vault cash | Staking NAV | LP NAV | Funded claims | Shares | Shareholder NAV |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Request pending | 10,000 | 60,000 | 30,000 | 0 | 100,000 | 100,000 |
| 10,000 unbonding | 10,000 | 60,000 | 30,000 | 0 | 100,000 | 100,000 |
| Returned to vault | 20,000 | 50,000 | 30,000 | 0 | 100,000 | 100,000 |
| Shares burned and cash reserved | 20,000 | 50,000 | 30,000 | 18,000 | 82,000 | 82,000 |
| User paid | 2,000 | 50,000 | 30,000 | 0 | 82,000 | 82,000 |

The payout becomes fixed at funding. Had NAV changed during unbonding, the vault would have repriced the escrowed shares and checked the user’s minimum. An LP unwind follows the same accounting. A decrease, a collection or a private swap output alone cannot fund the claim.

## 8. Decisions and acceptance checks

| Decision | Proposed starting point | Consequence |
| --- | --- | --- |
| Who can spend LP records and recover keys? | Name an operator, an inventory and withdrawal custodian, and a recovery process. Keep the LP cap at zero until approved. | Without that agreement, only staking and idle cash are eligible. |
| Who bears gains and losses during a withdrawal? | Keep shares in escrow until the vault can fund the full redemption. | The user stays exposed to portfolio returns while waiting. |
| How should shares be issued? | Select a vault-specific ARC-22 share program with public approvals, restricted mint and burn, and defined freeze handling. | Specify the seed, minimum deposit and treatment of blocked claims before launch. |
| Which inputs can change NAV or weights? | Specify approved pools, validator, pricing references, inventory attestations, return horizon, staleness limits and caps. | A forecast can change weights. Only verified or explicitly trusted holdings and prices affect NAV. |
| Who can pause, rotate roles and recognize losses? | Separate emergency pause authority from authority to resume pricing or write down assets. | Operators cannot use a routine report to erase an unreconciled shortfall. |

### Acceptance checks

- A stale quote, wrong caller, unapproved strategy or failed transfer cannot mint shares or increase recorded capital.
- Pending shares cannot be transferred or redeemed twice. Funded claims survive a valuation pause, cannot be invested and can be paid only once.
- An expired plan blocks discretionary allocation while an eligible redemption can still raise cash. Repeated calls cannot duplicate an allocation or start a second unbond.
- A full unbond caused by the minimum balance, an externally submitted native claim and a forced validator exit all reconcile without double counting.
- A rebalance retires the old ID. Missing successor evidence halts pricing. Decrease, collect, conversion and repayment count each unit of value exactly once.
- A manager change cannot be treated as recovery of an outstanding NFT. A failed LP return stays visible as an unresolved exposure.

## 9. Technical references

The design uses the source snapshots below. It does not establish the deployed edition of any program or claim that the proposed interfaces have passed compilation or network tests.

- [Leo interfaces, dynamic calls and mapping reads](https://docs.leo-lang.org/language/programs_in_practice/interfaces) and [finalization](https://docs.aleo.org/build/leo/documentation/guides/finalization/).
- [Aleo program addresses and private records](https://docs.aleo.org/learn/core-concepts/programs/) and the [ARC-22 proposal and interface discussion](https://github.com/aleo-labs-protocol/ARCs/discussions/125).
- [Aleo staking](https://docs.aleo.org/participate/staking/) and [credits.aleo at 63c6f99](https://github.com/ProvableHQ/snarkVM/blob/63c6f99f105aeac0aba9f198043206a740e8a7ff/synthesizer/program/src/resources/credits.aleo#L295-L730). See the bond, aggregate unbond and public claim paths.
- Shield Swap at `6676393`. [PositionNFT](https://github.com/ProvableHQ/amm-v3/blob/6676393c723ba5d3caad688dde20731c8896128c/shield_swap/src/main.leo#L332-L350), [mint through burn](https://github.com/ProvableHQ/amm-v3/blob/6676393c723ba5d3caad688dde20731c8896128c/shield_swap/src/main.leo#L779-L1152), [decrease accounting](https://github.com/ProvableHQ/amm-v3/blob/6676393c723ba5d3caad688dde20731c8896128c/shield_swap/src/main.leo#L2755-L2788) and [fee settlement](https://github.com/ProvableHQ/amm-v3/blob/6676393c723ba5d3caad688dde20731c8896128c/shield_swap/src/main.leo#L3253-L3287).
- [Wrapped LP collection](https://github.com/ProvableHQ/amm-v3/blob/6676393c723ba5d3caad688dde20731c8896128c/shield_swap_lp_router/src/main.leo#L448-L495), [rebalance funding variants](https://github.com/ProvableHQ/amm-v3/blob/6676393c723ba5d3caad688dde20731c8896128c/shield_swap_rebalance_router/src/main.leo#L823-L996) and [oracle checks and limitations](https://github.com/ProvableHQ/amm-v3/blob/6676393c723ba5d3caad688dde20731c8896128c/ORACLE.md).
