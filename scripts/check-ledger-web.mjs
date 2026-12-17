// Run only from local-ledger.mjs. Test the actual browser decoder against the
// ephemeral node instead of a re-serialized fixture or a second parser.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'

const [api, account] = process.argv.slice(2)
assert.match(api, /^http:\/\/127\.0\.0\.1:\d+\/testnet$/)
const requireWeb = createRequire(new URL('../web/package.json', import.meta.url))
const { tsImport } = await import(pathToFileURL(requireWeb.resolve('tsx/esm/api')))
const { fetchState } = await tsImport('../web/src/network.ts', import.meta.url)
const config = { api, network: 'testnet', ageLimit: 5 }
const publicView = await fetchState(config)
const walletView = await fetchState(config, account)
assert.equal(publicView.snapshot, walletView.snapshot)
assert.deepEqual(publicView.rows, walletView.rows)
assert.equal(publicView.requests.length, 0)
assert.equal(publicView.shares, 0n)
assert(walletView.shares > 0n)
assert.equal(walletView.rows.length, 2)
for (const row of walletView.rows) assert(row.assets >= 10_000_000_000n)
if (walletView.head !== '0field') {
  assert(walletView.requests.some(req => req.id === walletView.head && req.status === 1))
}
console.log('Frontend reconciled public allocations and depositor balances at snapshot', String(walletView.snapshot))

const script = fileURLToPath(new URL('../web/scripts/keeper.ts', import.meta.url))
const output = execFileSync(process.execPath, [requireWeb.resolve('tsx/cli'), script, api], { encoding: 'utf8' })
const { proposal, snapshot } = JSON.parse(output)
assert.equal(snapshot, String(walletView.snapshot))
assert.equal(proposal.function, walletView.head === '0field' ? 'allocate' : 'start_unbond')
if (walletView.head !== '0field') assert.equal(proposal.inputs[1], walletView.head)
console.log('Permissionless keeper proposal verified:', proposal.function)
