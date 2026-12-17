# ShieldVault

ShieldVault pools public ALEO and issues transferable shALEO shares. Two staking programs each delegate to one validator. A depositor can redeem from free cash or queue shares while native stake unbonds. The vault publishes the balances, validator destinations, weights, limits and valuation heights for both the dashboard and other Aleo programs.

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
| `make test-contracts` | Run the Leo suites with the built-in testnet ledger and verify that both staking instances are in sync. |
| `make test-web` | Run accounting, decoder, keeper, UI and wallet-adapter tests. Wallet tests use a simulated provider. |
| `make ledger` | Start a temporary loopback devnode, deploy the programs and exercise deposits, staking, exits, cross-program reads, frontend reads and keeper proposals. |
| `make check` | Run all three test groups. |

The ledger runner uses only Leo's public disposable development account, a fresh temporary home directory and local program copies. It skips proof and deployment certificate generation. It checks transaction acceptance on the ledger and checks that rejected operations preserve balances. The node and state are discarded when the runner exits.

## Programs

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
