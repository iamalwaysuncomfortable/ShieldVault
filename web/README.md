# ShieldVault web app

Run from this directory with Node.js 24 and npm.

```sh
npm ci
npm run dev
```

## Try the local demo

The default mode uses in-memory balances. It makes no network reads and never connects to a wallet. Reload the page or select **Reset demo** to restore the starting balances.

- Expand a validator to inspect its target after the buffer, cap, current allocation, pending returns and valuation height. Expand **Vault cash** to see the buffer, reserves and available cash.
- Enter a deposit of at least 1 ALEO or withdraw up to 8,000 shALEO immediately from the initial state.
- To reproduce the worked example, reset the demo, select **Withdraw**, enter `18000` and select **Queue withdrawal**. Under **Withdrawals**, start unbonding, advance 360 blocks, return the funds to the vault and reserve the payout. Each still-bonded validator earns a simulated 50 ALEO during this interval. Claim the resulting 18,018 ALEO.
- Cancel before funding to recover shares. Any unbond already in progress continues. Set the minimum above the estimate to try deferral and requeueing.

The demo combines share approval with the simulated withdrawal. Its reward amounts and block advances illustrate the accounting and do not forecast returns.

## Read a deployed vault

Set the network explicitly in `.env.local` and restart Vite. The API setting is the base before the network segment.

```dotenv
VITE_ALEO_NETWORK=testnet
VITE_ALEO_API=https://edge.provable.com/api/v2
VITE_MAX_AGE_BLOCKS=5
```

Supported modes are `demo` (default), `testnet` and `mainnet`. Only select a network after independently checking the intended deployment, validators and program code. Vite embeds these settings in the client bundle. Never put credentials or signing keys in them.

The client expects the repository’s `shield_vault_test_v1.aleo`, `shield_shares_test_v1.aleo`, `shield_stake_a_test_v1.aleo` and `shield_stake_b_test_v1.aleo` programs. It checks the asset, share identifier, strategy program names and addresses, snapshot ID, row totals and targets. It uses the configured endpoint for public reads and trusts its responses. It does not verify deployment bytecode or independently prove API results. A custom API endpoint changes only reads. Shield Wallet submits on its selected network, so never submit against an unrelated local ledger or fork.

The app reads public mappings without a wallet and checks the oldest report against the latest block. If a refresh fails, the last complete snapshot stays visible and submissions are disabled. A reload only reads state. The **Refresh on-chain** action on a stale report requests a wallet transaction and can incur a fee. Paused pricing blocks new orders while leaving cancellations and funded claims available.

## Use Shield Wallet

Open the deployed app in a browser with the Shield provider. Connecting requests the public address with no record decryption. All transfers, balances, requests and allowances here are public. Network fees apply. Leave enough public ALEO to pay fees.

- **Deposit** calls `deposit_min`. The displayed minimum rounds up to whole microshares after a 0.01% tolerance. Settlement below the minimum fails.
- **Withdraw now** calls `withdraw_at_most` for the displayed ALEO payout. The input is the maximum share burn. A higher price can leave unused shares and allowance.
- When needed, approve only the missing share allowance for the vault. Check the transaction status, then submit the withdrawal separately. No approval or withdrawal is submitted automatically.
- **Queue withdrawal** escrows shares with the displayed minimum. An eligible older request takes priority. Keepers must settle live requests on-chain. Pending or deferred shares can be cancelled, deferred shares can be requeued at a new minimum, and a funded payout can be claimed once.

The pending wallet reference is saved locally by network and public address. Reconnect and select **Check status** to reconcile it. If the result is uncertain, verify it in Shield Wallet before taking another action.

## Verification

```sh
npm test
npm run build
```

Tests cover integer accounting, the withdrawal lifecycle, public mapping decoding and UI interactions in jsdom. The live-mode tests exercise the installed Shield adapter using a simulated injected wallet and HTTP responses. They submit no real transactions. The production build writes to `dist/`.
