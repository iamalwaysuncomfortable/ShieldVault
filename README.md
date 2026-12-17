# ShieldVault

ShieldVault pools public ALEO and issues transferable shALEO shares. The [v2 vault](#v2-configurable-staking) supports one to four distinct validators. The original v1 vault uses two fixed validators. Each version has its own share token. A depositor can redeem from free cash or queue shares while native stake unbonds. The vault publishes balances, validator destinations, weights, limits and valuation heights for dashboards and other Aleo programs.

**Unaudited mainnet test deployment.** Transactions and positions are public. Use the offline demo or the isolated local ledger for evaluation. The default demo never connects to mainnet.

## Try it locally

Use Node.js 24 and npm. Run these commands from the repository root.

```sh
make install
make demo
```

Open [web/dist/demo.html](web/dist/demo.html) in a browser. Everything runs in memory. No wallet, server or network is needed. To exercise the queue, withdraw 18,000 shALEO, follow **Simulate settlement** through funding, then claim the payout. Reset restores the starting balances. The simulated reward is illustrative.

Use `make dev` for the Vite development server. See the [web app guide](web/README.md) for Shield Wallet setup, live read configuration and recovery of pending transactions.

## Build and verify

Install Leo 4.4.5 for the contracts. The vault imports native `credits.aleo` and uses local source dependencies. No private key or deployment is required to build.

| Command | What runs |
| --- | --- |
| `make build` | Compile the Leo programs, type-check the frontend, build the site and package the offline demo. |
| `make test-contracts` | Run both versions of the staking contracts on Leo's built-in test ledger and check the generated delegators. |
| `make test-v2` | Run the v2 Leo tests and check the generated delegators. |
| `make test-web` | Run accounting, decoder, keeper, UI and wallet-adapter tests. Wallet tests use a simulated provider. |
| `make ledger` | Start a temporary loopback devnode, deploy the programs and exercise deposits, staking, exits, cross-program reads, frontend reads and keeper proposals. |
| `make ledger-v2` | Exercise validator configuration, migration, accounting and queued withdrawals on a disposable ledger. |
| `make check` | Run contract and web tests and both ledger suites. |

The ledger runner uses disposable development accounts, a fresh temporary home directory and local program copies. It checks transaction acceptance and verifies that rejected operations preserve balances. The node and state are discarded when the runner exits. The default run skips proofs and deployment certificates. Run `node scripts/local-ledger.mjs --v2 --proofs` to generate them locally. Add `--tx-dir` with an absolute path to an empty directory outside this repository to retain confirmed transactions.

## V2 configurable staking

The [vault](contracts/shield_vault_test_v2/src/main.leo) uses [v2 shares](contracts/shield_shares_test_v2/src/main.leo) and four independent delegator addresses. Only the owner can change validator selections. Each [delegator](contracts/shield_stake_a_test_v2/src/main.leo) controls its own native withdrawal address and can return funds only to the vault. The owner has no function to redirect those funds. Each change preserves the vault address, outstanding shares and withdrawal queue.

Deploy `shield_shares_test_v2.aleo`, all four `shield_stake_{a,b,c,d}_test_v2.aleo` programs, then `shield_vault_test_v2.aleo`. The [example reader](contracts/vault_reader_test_v2/src/main.leo) is optional. The shared `vault_types` library supplies `IVault` and `IStrategy`. To update generated delegators, edit A and run `node scripts/generate-staking.mjs`.

### V2 mainnet test deployment

Confirmed transactions include [shares](https://api.explorer.provable.com/v1/mainnet/transaction/confirmed/at1swptxt2mf74jg24chh40nec8u7r28528epdyclqp7kp928v0myqsy07e4h), [delegator A](https://api.explorer.provable.com/v1/mainnet/transaction/confirmed/at1qsz8sfk7uxsmhee6fpgkhkx4ghre0jy4vntyzp4rf5p9jt2xfyqq8aa5ek), [delegator B](https://api.explorer.provable.com/v1/mainnet/transaction/confirmed/at109x8qjjs0f9v3x0psv9x2n43f8sf2t79daezw6munj82sykpeyxql4hktv), [delegator C](https://api.explorer.provable.com/v1/mainnet/transaction/confirmed/at1ds7m8ylcwfrs4yk3ejlmtsdzjqj9hs2vg7q7lm546xz423acvq9segdgca), [delegator D](https://api.explorer.provable.com/v1/mainnet/transaction/confirmed/at1lmj8um32wep57l4wsyxksnaudde5fu5kn5qcjpr6u4ejf0029v9smwlgxx), [vault](https://api.explorer.provable.com/v1/mainnet/transaction/confirmed/at19aefppf9kdy06nz2cmwmqrx9xqhappd8fx7e09tx9qwnse82yc9sfpvs6q), [reader](https://api.explorer.provable.com/v1/mainnet/transaction/confirmed/at197km0975wgk205az757cdzv2qz9y4nqy298fnh3gjsju4cmwmvrsrk8s5m) and [initialization](https://api.explorer.provable.com/v1/mainnet/transaction/confirmed/at1fxaarwg65463p8mg9ear0ugur6wnw4lmt4s28mhuecazs5ch8cyqyk8re4). The vault started with one validator in slot A. Check the [current vault state](https://edge.provable.com/api/v2/mainnet/program/shield_vault_test_v2.aleo/mapping/vault_state/true) and [allocation rows](https://edge.provable.com/api/v2/mainnet/program/shield_vault_test_v2.aleo/mapping/allocation_rows/true) before transacting. Use the vault's deposit function to receive shares. Direct transfers to program addresses are donations.

### Start with one validator

1. The deployer calls `initialize(validator, seed_shares)` once. This configures A. The validator must be open, in committee, have commission below 100% and have no unbonding entry. Check reward eligibility separately. The initial 1 ALEO and any prior donations to the vault or any of the four delegators are permanently locked. With empty accounts use `1000000u128` seed shares. Recheck all five balances before signing.
2. Use `deposit` or `deposit_min` to receive shares. A direct transfer mints no shares. With an empty launch and no intervening changes, a deposit of 11,999 ALEO brings NAV to 12,000 ALEO including the seed. Allow additional public funds for transaction fees.
3. Anyone can call `allocate('shield_stake_a_test_v2', validator, 10000000000u128)` to bond 10,000 ALEO. The remaining 2,000 ALEO forms the cash buffer. At this point immediate withdrawal capacity is zero. A queued withdrawal can use unreserved cash.

### Add, move or remove a validator

Use the program identifier, such as `'shield_stake_c_test_v2'`, for the strategy argument. Only A through D are accepted. Calls to the delegators themselves require the vault as caller.

- `set_validator(strategy, validator)` adds an unused slot or changes a settled slot. Destinations must be distinct. `remove_validator(strategy)` clears a settled slot for reuse. At least one configured slot must remain.
- To move a bond, the owner calls `unstake(strategy, assets)` with the current bonded balance in microcredits. The contract accepts small reward drift only if the native operation releases the entire bond. The slot enters status 3 and stops accepting allocations. The old destination and all assets remain visible during settlement.
- At the reported unlock height, anyone can call `credits.aleo/claim_unbond_public` with the **delegator program address** and then `collect(strategy, assets)` with its liquid balance. The native delay is 360 blocks. A second exit cannot restart the timer through the vault. Complete any pending withdrawal before reconfiguring the slot.
- The owner can now set the replacement validator, re-enable the old one, or remove the slot. A separate `allocate` transaction bonds to the new destination. Depositor requests take priority. Anyone can advance the queue with `fund_withdrawal` and the depositor claims with `claim_withdraw`.

Each configured slot gets an equal target on NAV above the 2,000 ALEO buffer, subject to a 60,000 ALEO allocation cap. An initial bond needs 10,000 ALEO per slot. Adding a slot changes targets without moving existing bonds. During a move, the departing slot has a zero target and its fraction remains available for its replacement. Removing it divides that fraction among the remaining slots. Asset targets round down to microcredits. For three slots the first displayed weight carries the extra basis point.

### Read v2 state

Use `get_strategy_breakdown()` or the `vault_state[true]` and `allocation_rows[true]` mappings. Read the first `strategy_count` rows. The rows are compacted after removal, so key them by program ID. Status 1 is active, 3 is moving and 0 is padding. The `format_allocations` helper formats caller-supplied data. Only the stored snapshot and its getters report vault holdings.

Read the vault and delegator on mainnet without a wallet or transaction fee. The API accepts an array of Leo inputs and returns an array of outputs.

```sh
base=https://edge.provable.com/api/v2/mainnet/program
curl -fsS -H 'Content-Type: application/json' --data '[]' "$base/shield_vault_test_v2.aleo/view/get_strategy_breakdown"
curl -fsS -H 'Content-Type: application/json' --data '[]' "$base/shield_stake_a_test_v2.aleo/view/get_staking_details"
```

Unsolicited cash at unused addresses is included once in NAV and in `vault_cash`. The `unassigned_cash[true]` mapping reports that subset. Sweep it with `collect` before spending it. Use `free_cash` for immediate redemptions. Only cash at the vault address less reserved payouts can fund a queued request.

The web app and its keeper command currently target v1. Use the v2 program IDs for v2 operations and fetch deployed bytecode when proving. The two deployments have independent balances.

## V1 programs

| Package | Responsibility |
| --- | --- |
| [vault_types](contracts/vault_types/src/lib.leo) | Shared `IVault` and `IStrategy` interfaces, public structs and integer pricing functions. |
| [shield_vault_test_v1.aleo](contracts/shield_vault_test_v1/src/main.leo) | Custody of cash, share pricing, registry, queue, reservations and public snapshots. |
| [shield_shares_test_v1.aleo](contracts/shield_shares_test_v1/src/main.leo) | Public balances, transfers and additive approvals. Only the vault can mint or burn. This implements the public transfer and approval subset of ARC-22, without private records or freeze lists. |
| [shield_stake_a_test_v1.aleo](contracts/shield_stake_a_test_v1/src/main.leo) and [shield_stake_b_test_v1.aleo](contracts/shield_stake_b_test_v1/src/main.leo) | Independent native delegators and withdrawal addresses. Edit A and run `node scripts/generate-staking.mjs` to regenerate B. |
| [vault_reader_test_v1.aleo](contracts/vault_reader_test_v1/src/main.leo) | Optional downstream example. It reads allocation mappings in its own view and checks imported views and dynamic mapping reads during finalization. |

The vault requires four programs. The reader is optional, and the shared library needs no deployment. Test fixtures use program identities to exercise authorization on isolated ledgers. Never deploy a test program as a production dependency.

### Mainnet test deployment

The confirmed transactions for [shares](https://api.explorer.provable.com/v1/mainnet/transaction/confirmed/at1vlemdpw6x86x9fgpc6t7x07aec29us2k8zrafy50ekj8450s05yspd9u3q), [strategy A](https://api.explorer.provable.com/v1/mainnet/transaction/confirmed/at1xcllqzhzd09m9x7zjc0nxrjf7q2h3z09gaz9quraxvqxu9j3wsqsjt7ttv), [strategy B](https://api.explorer.provable.com/v1/mainnet/transaction/confirmed/at10ncxj0wluv39gnslq2yck3zdntym8dpv8uuu0xveaj7v5dgcryrsu7xt03), [vault](https://api.explorer.provable.com/v1/mainnet/transaction/confirmed/at1czt2dvhut343slxnwg0rrlehy9n36c6cafdtgrelmtrlzhzgucxqljnrcr), and [reader](https://api.explorer.provable.com/v1/mainnet/transaction/confirmed/at1meyhwt64wgyw7s6qky0wya79fv3h7e7c20ucr4c6lyg2hsvgxuqs2tdgj9) include the immutable program code and owner. Check the [vault state](https://api.explorer.provable.com/v1/mainnet/program/shield_vault_test_v1.aleo/mapping/vault_state/true) before connecting a wallet. A null value means the vault has not been initialized.

For execution, fetch the deployed programs and their dependencies from the network. With Leo 4.4.5, run `leo execute --no-local` from outside a Leo package and specify the full program and function name. Recompiling a dependency inside a different package can change its checksum and invalidate the proof.

### Configuration and authority

Each program uses an immutable constructor. The deployment order is shares, both strategies, then the vault. Verify program IDs, code, ownership and immutability before using a deployment. Program names determine the addresses used throughout the contracts and frontend.

The vault deployer calls `initialize(validator_a, validator_b, seed_shares)` once with two distinct open committee members. Initialization transfers 1 ALEO from the deployer and permanently locks the seed shares in the vault. With empty program balances the input is `1000000u128`. Any pre-existing assets at the vault or strategies increase the required seed share count one for one. The deployer may pause pricing, resume after reconciliation, or retire an instance permanently. They cannot redirect a withdrawal, replace a validator or change a weight.

This build uses a 1 ALEO minimum deposit, a 2,000 ALEO operating buffer and two equal targets on NAV above that buffer. Each strategy can receive allocations up to 60,000 ALEO. Earned rewards can take its value above the cap. If one instance retires, its target becomes zero. Unused capital stays in cash. The programs enforce committee and delegation checks on new bonds. Monitor validator performance and the network's reward eligibility threshold separately. The contracts do not compute total committee stake or promise a yield.

### Deposits and exits

All amounts are integers with six decimal places. Shareholder NAV equals vault cash plus both strategies' assets minus funded payouts. Pending returns, unbonding and liquid balances within a strategy are already part of its total.

- `deposit_min(assets, min_shares)` mints at the finalization price, rounding shares down. The app sets a one-basis-point tolerance. `withdraw_at_most(max_shares, assets_out)` pays exactly the specified cash, rounding the burn up. Only the actual burn consumes allowance. The token reads the amount from a temporary vault mapping that is removed in the same transaction.
- `deposit(assets, shares_out)` and `withdraw_immediate(shares, assets_out)` enforce exact quotes. A block of rewards can invalidate a quote. Immediate withdrawals require sufficient cash above reserves and the buffer, and an empty eligible queue.
- For a withdrawal, approve the missing share allowance first. `request_withdraw(shares, min_assets, request_id)` moves shares to escrow. Use a unique nonzero field. Escrowed shares earn until the head request is funded. A deferred request can be requeued with a new minimum. The owner can cancel a queued or deferred request by supplying its ID and exact shares.
- Funding burns escrow and reserves a fixed payout. Only the owner can call `claim_withdraw(request_id, assets)` for that amount. A pricing pause preserves cancellations and funded claims.

### Keeping the vault running

An operator or any other caller can advance settlement. Run the read-only command against a trusted API that supports program views and public mappings. Include the network segment in the URL.

```sh
npm --prefix web run keeper -- http://127.0.0.1:3030/testnet
```

The command prints one proposed program, function and typed inputs, or `null` when there is nothing to do. It has no signer. Review the proposal, submit it through an authorized wallet or transaction service, wait for confirmation and query again. No background keeper is bundled. Without callers, idle deposits stay in cash and queued claims can wait indefinitely.

1. The oldest eligible request takes precedence. Defer an unmet minimum or fund the request when unreserved cash covers its current value.
2. If cash is short, request an unbond from an eligible strategy, preferring excess above target. The vault limits requests to the shortfall plus buffer. A sub-minimum residual can force a full exit.
3. At maturity anyone can call `credits.aleo/claim_unbond_public` for the strategy address. Then `collect` transfers strategy cash to the vault. This also recovers surplus after a forced exit. Reprice before funding.
4. With no eligible queue, exit any retired stake and fill the largest eligible deficit with available cash. For existing bonds, the keeper leaves 1 ALEO of room for rewards that may arrive before settlement. Refresh the proposal if the transaction is rejected. Changes in weight alone do not trigger unbonding.

### Public reads

Use `get_strategy_breakdown()` for a single vault snapshot with its allocation table. Read only the first `strategy_count` rows of the four-slot array. Identify each instance by program ID. The frontend brackets public mapping reads with `vault_state[true].snapshot_id` checks. Other programs can import the views in finalization or read the shared mappings directly.

`get_vault_state()` returns the compact summary. A strategy's `get_strategy_state()` returns its last report, `get_live_state()` reads current native holdings and `get_staking_details()` reports the validator, commission, native bond and unlock height. A read never refreshes the published vault snapshot. Use `refresh()` to reconcile it on-chain. Consumers should verify program identity, pause state, snapshot and row ages, and their own pricing limits.

Leo emits checks-effects-interactions warnings where the programs reconcile actual balances after native transfers and clean up temporary settlement state. The current paths use immutable dependencies and a fixed allowlist. Reassess these call boundaries before extending the strategy set. The local tests do not validate public deployment availability, proof costs, network fees or operating procedures.
