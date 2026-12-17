import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'
import { BHP256, Plaintext } from '@provablehq/sdk/mainnet.js'
import { Account, RecordPlaintext } from '@provablehq/sdk/testnet.js'

const run = promisify(execFile)
const program = 'shieldvault_eth_v1.aleo'
const token = 'arc20_eth.aleo'
const roles = 'arc20_multisig_core.aleo'
const devDigest = '3def408e08b011007f061f49779544e663466ab80d09b7a250f59438d8061404'
const amount = 5_000_000_000_000n
const vault = '1090038148714597956994399509433463985120592595171field'
const other = '388141017863767058807343674443113880341975110362field'
const id = '[1u128, 2u128]'
const commitment = '7322510238244922286299789199177650876396777543003985140576265453371415946467field'

// Compile a clean copy so a local CLI configuration or old artifact can't influence the test.
let folder
before(async () => {
  folder = await mkdtemp(join(tmpdir(), 'sv-eth-build-'))
  await mkdir(join(folder, '.aleo'))
  await mkdir(join(folder, 'src'))
  for (const path of ['program.json', 'src/main.leo']) {
    await copyFile(new URL(path, import.meta.url), join(folder, path))
  }
  await run('leo', ['--disable-update-check', 'build', '--network', 'mainnet', '--endpoint', 'https://api.explorer.provable.com/v1'], {
    cwd: folder, env: { HOME: folder, PATH: process.env.PATH }, timeout: 120000,
  })
})
after(async () => {
  if (folder) await rm(folder, { recursive: true, force: true })
})

const artifact = name => join(folder, 'build', name.split('.')[0], name)

function hash(plaintext) {
  const value = Plaintext.fromString(plaintext)
  const bhp = new BHP256()
  const digest = bhp.hash(value.toBitsLe())
  try {
    return digest.toString()
  } finally {
    digest.free()
    bhp.free()
    value.free()
  }
}

test('deposit authorization uses the same BHP256 encoding as the client', () => {
  assert.equal(hash(id), commitment)
})

test('the mainnet artifact has the required record and transition layout', async () => {
  const source = await readFile(artifact(program), 'utf8')
  assert.deepEqual([...source.matchAll(/^function (\w+):/gm)].map(match => match[1]),
    ['authorize', 'deposit', 'mint', 'transfer', 'burn', 'settle'])
  const functionBody = name => source.split('function ' + name + ':')[1].split(/\n(?:finalize|function) /)[0]
  const outputs = name => [...functionBody(name).matchAll(/output \w+ as ([^;]+);/g)].map(match => match[1])
  assert.equal((source.match(/call arc20_eth\.aleo\/transfer_private /g) ?? []).length, 2)
  assert.deepEqual(outputs('deposit'), ['Request.record', 'shieldvault_eth_v1.aleo/deposit.future'])
  assert.deepEqual(outputs('mint'), ['SvEth.record', 'shieldvault_eth_v1.aleo/mint.future'])
  assert.deepEqual(outputs('transfer'), ['SvEth.record'])
  assert.deepEqual(outputs('burn'), ['Request.record', 'shieldvault_eth_v1.aleo/burn.future'])
  assert.deepEqual(outputs('settle'), ['shieldvault_eth_v1.aleo/settle.future'])
})

async function localEndpoint() {
  const socket = createServer().listen(0, '127.0.0.1')
  await once(socket, 'listening')
  const address = '127.0.0.1:' + socket.address().port
  await new Promise(resolve => socket.close(resolve))
  return address
}

function readNote(account, ciphertext) {
  assert(account.ownsRecordCiphertext(ciphertext))
  const record = RecordPlaintext.fromString(account.decryptRecord(ciphertext))
  try {
    const data = record.toJsObject()
    assert.equal(data.owner, String(account.address()) + '.private')
    return data
  } finally {
    record.free()
  }
}

test('one authorized deposit creates a transferable receipt and settles only to the final holder', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'sv-eth-ledger-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const env = { HOME: cwd, PATH: process.env.PATH, TMPDIR: cwd }
  await mkdir(join(cwd, '.aleo'))
  const socket = await localEndpoint()
  const url = 'http://' + socket
  const flags = ['--devnet', '--network', 'testnet', '--endpoint', url, '--offline', '--broadcast', '--yes']
  const help = await run('leo', ['--disable-update-check', 'devnode', '--help'], { cwd, env })
  const key = help.stdout.match(/APrivateKey\w+/)?.[0]
  assert(key && createHash('sha256').update(key).digest('hex') === devDigest)
  const faucet = new Account({ privateKey: key })
  const operator = new Account()
  const alice = new Account()
  const bob = new Account()
  const addr = account => String(account.address())
  const node = spawn('leo', ['--disable-update-check', 'devnode', 'start', '-a', socket, '-v', '0'],
    { cwd, env: { ...env, PRIVATE_KEY: key }, stdio: 'ignore' })
  t.after(async () => {
    for (const account of [faucet, operator, alice, bob]) account.destroy()
    if (node.exitCode === null && node.signalCode === null) {
      const done = once(node, 'close')
      node.kill('SIGTERM')
      await done
    }
  })
  const query = async path => {
    const r = await fetch(url + '/testnet/' + path, { signal: AbortSignal.timeout(5000), redirect: 'error' })
    assert(r.ok, 'Missing ledger data ' + path)
    return r.json()
  }
  for (let i = 0; ; i++) {
    assert(i < 100 && node.exitCode === null, 'Start the isolated Leo devnode')
    if (await query('block/height/latest').catch(() => null) >= 25) break
    await sleep(250)
  }
  const file = name => join(cwd, name)
  for (const name of [roles, token, program]) {
    let source = await readFile(artifact(name), 'utf8')
    if (name === token) {
      // Grant only the disposable faucet mint rights on this isolated ledger.
      const marker = 'set 0u128 into token_supply__[false];'
      assert(source.includes(marker))
      source = source.replace(marker, marker + '\n    set 1u16 into address_to_role[' + addr(faucet) + '];')
    }
    await writeFile(file(name), source)
  }
  async function submit(account, label, args) {
    const height = await query('block/height/latest')
    try {
      await run('leo', ['--disable-update-check', ...args, ...flags], {
        cwd, env: { ...env, PRIVATE_KEY: account.privateKey().to_string() },
        timeout: 90000, maxBuffer: 4_000_000,
      })
    } catch (error) {
      const message = String(error.stdout ?? '') + String(error.stderr ?? '')
      const code = message.match(/\[E[A-Z]+\d+\]/)?.[0] ?? error.code
      const clue = message.replace(/\x1b\[[0-9;]+m/g, '').split('\n')
        .filter(line => /Error:|error:|failed|not found|unrecognized|missing|expected/i.test(line))
        .map(line => line.replace(/\S{39,}/g, '[redacted]')).join(' ').slice(0, 250)
      throw new Error('Local Leo rejected ' + label + ' ' + code + ' ' + clue)
    }
    const block = await query('block/latest')
    assert.equal(block.header.metadata.height, height + 1)
    assert.equal(block.transactions.length, 1)
    const [tx] = block.transactions
    assert.equal(tx.status, 'accepted', label)
    return tx.transaction
  }
  async function execute(signer, contract, name, ...inputs) {
    const target = contract + '::' + name
    const source = contract === 'credits.aleo' ? ['--no-local'] : ['--path', file(contract), '--imports-dir', cwd]
    const tx = await submit(signer, target, ['execute', ...source, target, ...inputs, '--skip-execute-proof'])
    const steps = tx.execution.transitions
    assert.equal(steps.at(-1).program, contract)
    assert.equal(steps.at(-1).function, name)
    return steps
  }
  const call = (account, fn, ...args) => execute(account, program, fn, ...args)
  // Finalizers are rejected by the ledger. Transition assertions fail before publication.
  const rejected = tx => assert.rejects(tx, { actual: 'rejected', expected: 'accepted' })
  const invalid = tx => assert.rejects(tx, /Stack evaluation failed:.*assert\.eq/)
  const supply = () => query('program/' + program + '/mapping/supply/true')
  const stage = () => query('program/' + program + '/mapping/stage/true')
  const output = (steps, index = 0) => steps.at(-1).outputs[index].value
  for (const account of [operator, alice, bob]) {
    await execute(faucet, 'credits.aleo', 'transfer_public', addr(account), '1000000000u64')
  }
  for (const name of [roles, token, program]) {
    const imported = [roles, token, program].slice(0, [roles, token, program].indexOf(name))
    const skip = imported.length > 0 ? ['--skip', ...imported] : []
    const tx = await submit(operator, name, ['deploy', '--path', file(name), '--imports-dir', cwd, '--skip-deploy-certificate', ...skip])
    assert.equal(tx.owner.address, addr(operator))
  }
  const starter = output(await execute(faucet, token, 'mint_private', addr(alice), (amount + 37n) + 'u128'))
  await call(operator, 'authorize', commitment)
  assert.equal(await stage(), '1u8')
  const nextCommitment = hash('[9u128, 10u128]')
  await rejected(call(operator, 'authorize', nextCommitment))
  assert.equal(await stage(), '1u8')
  await rejected(call(alice, 'deposit', starter, addr(operator), '[99u128, 2u128]', vault))
  await rejected(call(alice, 'deposit', starter, addr(bob), id, vault))
  await invalid(call(alice, 'deposit', starter, addr(operator), id, '1field'))
  assert.equal(await stage(), '1u8')
  const deposit = await call(alice, 'deposit', starter, addr(operator), id, vault)
  assert.equal(deposit.length, 2)
  assert.equal(deposit[0].program, token)
  assert.equal(deposit[0].function, 'transfer_private')
  assert.equal(readNote(alice, deposit[0].outputs[0].value).amount, 37n)
  assert.equal(readNote(operator, deposit[0].outputs[1].value).amount, amount)
  const receiptRequest = readNote(operator, output(deposit))
  assert.equal(receiptRequest.amount, amount)
  assert.equal(receiptRequest.recipient, addr(alice))
  assert.equal(receiptRequest.vault, vault)
  assert.equal(receiptRequest.withdrawal, false)
  assert.equal(await stage(), '2u8')
  const shares = '4800000000000u128'
  const mintProof = '[3u128, 4u128]'
  await rejected(call(operator, 'authorize', nextCommitment))
  const minted = await call(operator, 'mint', output(deposit), shares, mintProof)
  assert.equal(readNote(alice, output(minted)).amount, 4_800_000_000_000n)
  assert.equal(await supply(), shares)
  await rejected(call(operator, 'authorize', nextCommitment))
  const transfer = await call(alice, 'transfer', output(minted), addr(bob))
  assert.equal(readNote(bob, output(transfer)).vault, vault)
  assert(!alice.ownsRecordCiphertext(output(transfer)))
  const burnId = '[5u128, 6u128]'
  await invalid(call(bob, 'burn', output(transfer), addr(operator), burnId, other))
  await rejected(call(bob, 'burn', output(transfer), addr(operator), id, vault))
  assert.equal(await stage(), '3u8')
  const burned = await call(bob, 'burn', output(transfer), addr(operator), burnId, vault)
  assert.equal(readNote(operator, output(burned)).recipient, addr(bob))
  assert.equal(await supply(), '0u128')
  assert.equal(await stage(), '4u8')
  const payout = amount + 3n
  await execute(faucet, token, 'mint_public', addr(operator), payout + 'u128')
  const shield = await execute(operator, token, 'shield', payout + 'u128')
  await rejected(call(operator, 'authorize', nextCommitment))
  await rejected(call(operator, 'settle', output(burned), output(shield), payout + 'u128', mintProof))
  assert.equal(await stage(), '4u8')
  const settle = await call(operator, 'settle', output(burned), output(shield), payout + 'u128', '[7u128, 8u128]')
  assert.equal(settle.length, 2)
  assert.equal(settle[0].program, token)
  assert.equal(settle[0].function, 'transfer_private')
  assert.equal(readNote(operator, settle[0].outputs[0].value).amount, 0n)
  assert.equal(readNote(bob, settle[0].outputs[1].value).amount, payout)
  assert(!alice.ownsRecordCiphertext(settle[0].outputs[1].value))
  assert.equal(await stage(), '5u8')
  assert.equal(await supply(), '0u128')
  await rejected(call(operator, 'authorize', commitment))
  await rejected(call(alice, 'authorize', nextCommitment))
  assert.equal(await stage(), '5u8')
  await call(operator, 'authorize', nextCommitment)
  assert.equal(await stage(), '1u8')
  assert.equal(await supply(), '0u128')
})
