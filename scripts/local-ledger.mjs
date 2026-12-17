// node scripts/local-ledger.mjs [--web | --v2] [--proofs] [--tx-dir /absolute/path]
// Deploy only to an ephemeral loopback ledger. No wallet or real funds are used.
// --web also exercises the frontend decoder, which needs the web dependencies.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values: { v2, web, proofs, "tx-dir": txDir } } = parseArgs({ options: {
  web: { type: "boolean" }, v2: { type: "boolean" }, proofs: { type: "boolean" }, "tx-dir": { type: "string" },
} });
assert(!v2 || !web, "--web checks the v1 client only");
if (txDir !== undefined) {
  assert(isAbsolute(txDir), "--tx-dir requires an absolute path");
  mkdirSync(txDir, { recursive: true, mode: 0o700 });
}
const version = v2 ? "v2" : "v1";
const VAULT = "shield_vault_test_" + version;
const SHARES = "shield_shares_test_" + version;
const READER = "vault_reader_test_" + version;
const STAKES = (v2 ? ["a", "b", "c", "d"] : ["a", "b"]).map(id => "shield_stake_" + id + "_test_" + version);
const PROGRAMS = [SHARES, ...STAKES, VAULT, READER];
const VAULT_ADDRESS = v2
  ? "aleo16ysm2g36wkzsd74ydrexgz09s7zlxlfn0aaszku59wnme675pqqsxwm58c"
  : "aleo1epp9jxvg4cacshlsdma8jcmsx3rv3v4a4h5pv7h8087tuvjhwu9sew8lx2";
const HOLDER = "aleo1rhgdu77hgyqd3xjj8ucu3jj9r2krwz6mnzyd80gncr5fxcwlh5rsvzp9px";
const UNIT = 1_000_000n;
const u128 = (amount) => amount + "u128";

const cwd = mkdtempSync(join(tmpdir(), "shield-ledger-"));
const env = { PATH: process.env.PATH, HOME: cwd, TMPDIR: cwd };
const options = { cwd, env: { ...env }, stdio: ["ignore", "pipe", "pipe"] };
const safe = (value) => String(value).replace(/(?:APrivateKey|AViewKey)\w+/g, "[redacted]").replace(/\x1b\[[0-9;]*m/g, "");
let devnode;
let logs = "";

function leo(...args) {
  try {
    return execFileSync("leo", ["--disable-update-check", ...args], {
      ...options, encoding: "utf8", timeout: proofs ? 600_000 : 90_000, maxBuffer: 16 * 1024 * 1024,
    });
  } catch (error) {
    throw new Error(safe([error.message, error.stdout, error.stderr].join("\n")));
  }
}

function confirmed(block, name) {
  assert.equal(block.transactions.length, 1);
  const [tx] = block.transactions;
  if (txDir) {
    const output = join(txDir, block.header.metadata.height + "-" + name + ".json");
    writeFileSync(output, JSON.stringify(tx), { flag: "wx", mode: 0o600 });
  }
  return tx;
}

async function freePort() {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  server.close();
  await once(server, "close");
  return port;
}

function amount(struct, field) {
  const value = struct.match(new RegExp("\\b" + field + ":\\s*(\\d+)u(?:8|16|32|64|128)\\b"));
  assert(value, "Missing numeric field " + field + " in " + struct);
  return BigInt(value[1]);
}

async function run() {
  // Skip the repository's .env, build artifacts, test programs, and all user
  // key stores. Only the public devnet fixture and temporary test accounts sign.
  mkdirSync(join(cwd, ".aleo"));
  // Proof mode reuses only the installed public proving parameters.
  if (proofs) symlinkSync(join(homedir(), ".aleo", "resources"), join(cwd, ".aleo", "resources"), "dir");
  const key = leo("devnode", "--help").match(/APrivateKey\w+/)?.[0];
  assert(key && createHash("sha256").update(key).digest("hex") ===
    "3def408e08b011007f061f49779544e663466ab80d09b7a250f59438d8061404",
    "Could not verify Leo's documented disposable devnet account");
  options.env.PRIVATE_KEY = key;
  const address = "127.0.0.1:" + await freePort();
  const endpoint = "http://" + address;
  const flags = ["--network", "testnet", "--endpoint", endpoint, "--offline", "--devnet", "--broadcast", "--yes"];
  devnode = spawn("leo", ["--disable-update-check", "devnode", "start", "--socket-addr", address, "-v", "0"], options);
  for (const stream of [devnode.stdout, devnode.stderr]) {
    stream.on("data", (chunk) => { logs = (logs + chunk).slice(-2000); });
  }

  async function read(path, init) {
    const result = await fetch(endpoint + "/testnet/" + path, { ...init, redirect: "error", signal: AbortSignal.timeout(8000) });
    if (!result.ok) throw new Error(path + " returned " + result.status + " " + await result.text());
    return result.json();
  }
  const height = () => read("block/height/latest");
  // Leo advances from genesis to the latest devnet consensus height at startup.
  for (let i = 0; ; i++) {
    if (devnode.exitCode !== null || i === 120) throw new Error("Devnode failed to start");
    if (await height().catch(() => 0) >= 25) break;
    await sleep(250);
  }
  console.log("In-memory devnode ready at height", await height());
  for (const name of [...PROGRAMS, "vault_types"]) {
    mkdirSync(join(cwd, name));
    const pkg = new URL("../contracts/" + name + "/", import.meta.url);
    copyFileSync(new URL("program.json", pkg), join(cwd, name, "program.json"));
    cpSync(new URL("src/", pkg), join(cwd, name, "src"), { recursive: true });
  }
  for (const name of PROGRAMS) {
    const skip = [VAULT, READER].includes(name) ? ["--skip", ...PROGRAMS.slice(0, PROGRAMS.indexOf(name))] : [];
    if (proofs) console.log("Proving deployment", name);
    leo("deploy", "--path", join(cwd, name), ...(proofs ? [] : ["--skip-deploy-certificate"]), ...flags, ...skip);
    const tx = confirmed(await read("block/latest"), name);
    assert.equal(tx.type, "deploy");
    assert.equal(tx.status, "accepted");
    assert.equal(tx.transaction.owner.address, HOLDER);
    assert.match(await read("program/" + name + ".aleo"), new RegExp("program " + name + "\\.aleo;"));
    console.log("Deployed", name + ".aleo");
  }

  const mapping = (program, name, key) => read("program/" + program + ".aleo/mapping/" + name + "/" + encodeURIComponent(key));
  const view = async (program, name, ...inputs) => {
    const [result] = await read("program/" + program + ".aleo/view/" + name, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(inputs),
    });
    return result;
  };
  async function transact(expected, program, name, ...inputs) {
    const before = await height();
    // Rebuilding imports as part of the vault can change their program checksums.
    // Use the same bytecode as the standalone deployments on this local node.
    if (proofs) console.log("Proving", program, name, expected);
    leo("execute", "--no-local", program + ".aleo::" + name, ...inputs, ...(proofs ? [] : ["--skip-execute-proof"]), ...flags);
    // Leo can exit successfully even for a transaction rejected in finalization.
    const block = await read("block/latest");
    assert.equal(block.header.metadata.height, before + 1);
    const tx = confirmed(block, name);
    assert.equal(tx.type, "execute");
    assert.equal(tx.status, expected, program + ".aleo/" + name);
    console.log(program + ".aleo/" + name, tx.status);
  }
  const execute = (...args) => transact("accepted", ...args);
  const summary = () => view(VAULT, "get_vault_state");
  const balance = (owner) => view(SHARES, "get_balance", owner);
  const allowance = () => view(SHARES, "get_allowance", HOLDER, VAULT_ADDRESS);
  const request = (id) => mapping(VAULT, "withdrawals", id);
  const holdings = () => Promise.all([
    summary(), mapping("credits", "account", VAULT_ADDRESS), view(SHARES, "get_total_supply"),
    balance(HOLDER), balance(VAULT_ADDRESS), allowance(), mapping(VAULT, "queue_head", "true"),
    mapping(VAULT, "allocation_rows", "true"),
  ]);
  async function reject(...args) {
    const before = await holdings();
    await transact("rejected", ...args);
    assert.deepEqual(await holdings(), before, "Rejected transaction changed vault or share state");
  }
  async function liveQuote() {
    // Block rewards can arrive after the last published vault snapshot.
    const state = await summary();
    const cash = amount(state, "vault_cash") - amount(state, "reserved_payouts");
    const a = amount(await view("shield_stake_a_test_v1", "get_live_state"), "total_assets");
    const b = amount(await view("shield_stake_b_test_v1", "get_live_state"), "total_assets");
    return { nav: cash + a + b, supply: amount(state, "share_supply") };
  }
  function checkWeb() {
    if (web) {
      const checker = fileURLToPath(new URL("./check-ledger-web.mjs", import.meta.url));
      execFileSync(process.execPath, [checker, endpoint + "/testnet", HOLDER], { cwd, env, stdio: "inherit", timeout: 30_000 });
    }
  }

  const committee = (await read("block/0")).ratifications[0].committee.members;
  const validators = Object.keys(committee).filter(id => committee[id][1] && committee[id][2] < 100).slice(0, v2 ? STAKES.length + 1 : 2);
  if (v2) {
    const { testConfigurableVault } = await import("./ledger-v2.mjs");
    // Keep the second signer in memory. Use it only against this loopback node.
    const guest = leo("account", "new", "--network", "testnet");
    const guestKey = guest.match(/APrivateKey\w+/)?.[0];
    const guestAddress = guest.match(/aleo1\w+/)?.[0];
    assert(guestKey && guestAddress && guestAddress !== HOLDER);
    await execute("credits", "transfer_public", guestAddress, "1000000000u64");
    async function rejectAsGuest(...args) {
      options.env.PRIVATE_KEY = guestKey;
      try { await reject(...args); }
      finally { options.env.PRIVATE_KEY = key; }
    }
    return testConfigurableVault({
      VAULT, SHARES, READER, VAULT_ADDRESS, HOLDER, STAKES, validators,
      UNIT, u128, amount, height, execute, reject, rejectAsGuest, mapping, view, summary, balance, request,
      advance: blocks => leo("devnode", "advance", String(blocks), "--socket-addr", address),
    });
  }
  assert.equal(validators.length, 2);
  await execute(VAULT, "initialize", ...validators, u128(UNIT));
  assert.equal(await balance(VAULT_ADDRESS), u128(UNIT));
  assert.equal(amount(await summary(), "net_assets"), UNIT);
  await reject(VAULT, "initialize", ...validators, u128(UNIT));
  const deposit = 23_000n * UNIT;
  await execute(VAULT, "deposit", u128(deposit), u128(deposit));
  assert.equal(await balance(HOLDER), u128(deposit));
  assert.equal(await view(SHARES, "get_total_supply"), u128(deposit + UNIT));

  const shares = 4_000n * UNIT;
  const small = "17field";
  const large = "18field";
  await reject(VAULT, "request_withdraw", u128(UNIT), u128(UNIT), small);
  await execute(SHARES, "approve_public", VAULT_ADDRESS, u128(UNIT + shares));
  await execute(VAULT, "request_withdraw", u128(UNIT), u128(UNIT), small);
  assert.equal(await allowance(), u128(shares));
  assert.equal(await balance(VAULT_ADDRESS), u128(2n * UNIT));
  await reject(VAULT, "request_withdraw", u128(UNIT), u128(UNIT), small);
  await reject(VAULT, "withdraw_immediate", u128(UNIT), u128(UNIT));
  await execute(VAULT, "fund_withdrawal", small, u128(UNIT));
  assert.equal(amount(await summary(), "reserved_payouts"), UNIT);
  await execute(VAULT, "claim_withdraw", small, u128(UNIT));
  assert.equal(amount(await request(small), "status"), 4n);
  assert.equal(await mapping("credits", "account", VAULT_ADDRESS), deposit + "u64");
  await reject(VAULT, "claim_withdraw", small, u128(UNIT));

  // A high minimum can be deferred without releasing the shares. A lower
  // minimum lets this depositor requeue the same escrow, then cancel it once.
  const deferred = "19field";
  const beforeCancel = await balance(HOLDER);
  await execute(SHARES, "approve_public", VAULT_ADDRESS, u128(UNIT));
  await execute(VAULT, "request_withdraw", u128(UNIT), u128(2n * UNIT), deferred);
  await execute(VAULT, "defer_withdraw", deferred);
  assert.equal(amount(await request(deferred), "status"), 2n);
  assert.equal(await mapping(VAULT, "queue_head", "true"), "0field");
  assert.equal(await balance(VAULT_ADDRESS), u128(2n * UNIT));
  await execute(VAULT, "requeue_withdraw", deferred, u128(UNIT));
  assert.equal(await mapping(VAULT, "queue_head", "true"), deferred);
  assert.equal(amount(await request(deferred), "status"), 1n);
  await reject(VAULT, "defer_withdraw", deferred);
  await execute(VAULT, "cancel_withdraw", deferred, u128(UNIT));
  assert.equal(amount(await request(deferred), "status"), 5n);
  assert.equal(amount(await summary(), "queued_shares"), 0n);
  assert.equal(await balance(HOLDER), beforeCancel);
  assert.equal(await balance(VAULT_ADDRESS), u128(UNIT));
  assert.equal(await allowance(), u128(shares));
  await reject(VAULT, "cancel_withdraw", deferred, u128(UNIT));

  // A 23,000 ALEO vault with a 2,000 buffer targets at most 10,500 per strategy.
  await reject(VAULT, "allocate", "'shield_stake_a_test_v1'", validators[0], u128(11_000n * UNIT));
  await execute(VAULT, "allocate", "'shield_stake_a_test_v1'", validators[0], u128(10_000n * UNIT));
  await execute(VAULT, "allocate", "'shield_stake_b_test_v1'", validators[1], u128(10_000n * UNIT));
  // Compare a downstream view of both mappings with the vault's view, then
  // consume the snapshot from a separate program in finalization.
  const snapshot = amount(await summary(), "snapshot_id");
  const report = await view(VAULT, "get_strategy_breakdown");
  const values = [...report.matchAll(/\ballocated_assets:\s*(\d+u128)/g)].map(match => match[1]);
  assert.equal(values.length, 4);
  assert.equal(await view(READER, "allocation_assets", "'shield_stake_a_test_v1'"), values[0]);
  assert.equal(await view(READER, "allocation_assets", "'shield_stake_b_test_v1'"), values[1]);
  await execute(READER, "check_snapshot", "'shield_vault_test_v1'", snapshot + "u64");
  await reject(READER, "check_snapshot", "'shield_vault_test_v1'", (snapshot - 1n) + "u64");
  assert.equal(amount(await summary(), "vault_cash"), 3_000n * UNIT);
  for (const program of ["shield_stake_a_test_v1", "shield_stake_b_test_v1"]) {
    assert(amount(await view(program, "get_staking_details"), "bonded") >= 10_000n * UNIT);
  }
  checkWeb();
  await execute(VAULT, "request_withdraw", u128(shares), u128(shares), large);
  assert.equal(await allowance(), "0u128");
  assert.equal(amount(await summary(), "queued_shares"), shares);
  assert.equal(amount(await request(large), "status"), 1n);
  checkWeb();
  await reject(VAULT, "fund_withdrawal", large, u128(shares));

  // The request needs about 1,000 more ALEO. Returning 2,000 partially restores
  // the buffer. The remaining native bond would fall below the minimum.
  const needed = 2_000n * UNIT;
  await reject(VAULT, "start_unbond", "'shield_stake_a_test_v1'", large, u128(4_000n * UNIT));
  const bonded = amount(await view("shield_stake_a_test_v1", "get_staking_details"), "bonded");
  await execute(VAULT, "start_unbond", "'shield_stake_a_test_v1'", large, u128(needed));
  const details = await view("shield_stake_a_test_v1", "get_staking_details");
  assert.equal(amount(details, "bonded"), 0n);
  assert.equal(amount(details, "unbonding"), bonded);
  assert.equal(amount(await view("shield_stake_a_test_v1", "get_strategy_state"), "pending_withdrawal"), needed);
  const unlock = Number(amount(details, "unlock_height"));
  assert.equal(unlock - await height(), 360);
  const breakdown = await view(VAULT, "get_strategy_breakdown");
  const staker = breakdown.match(/program_name:\s*'shield_stake_a_test_v1',\s*program_address:\s*(aleo1\w+)/)[1];
  leo("devnode", "advance", "360", "--socket-addr", address);
  assert.equal(await height(), unlock);
  await execute("credits", "claim_unbond_public", staker);
  const claimed = await view("shield_stake_a_test_v1", "get_live_state");
  assert.equal(amount(claimed, "liquid_assets"), bonded);
  assert.equal(amount(claimed, "total_assets"), bonded);
  await execute(VAULT, "collect", "'shield_stake_a_test_v1'", u128(needed));
  const remaining = await view("shield_stake_a_test_v1", "get_strategy_state");
  assert.equal(amount(remaining, "pending_withdrawal"), 0n);
  assert.equal(amount(remaining, "total_assets"), bonded - needed);

  const { nav, supply } = await liveQuote();
  await execute(VAULT, "fund_withdrawal", large, u128(shares));
  const funded = await request(large);
  const payout = amount(funded, "assets");
  assert.equal(amount(funded, "status"), 3n);
  assert.equal(payout, shares * nav / supply);
  assert(payout > shares, "Expected staking rewards to accrue during the queue");
  assert.equal(amount(await summary(), "reserved_payouts"), payout);
  assert.equal(await view(SHARES, "get_total_supply"), u128(supply - shares));
  assert.equal(await balance(VAULT_ADDRESS), u128(UNIT));
  await execute(VAULT, "set_paused", "true");
  assert.match(await summary(), /pricing_paused:\s*true/);
  await reject(VAULT, "cancel_withdraw", large, u128(shares));
  await execute(VAULT, "claim_withdraw", large, u128(payout));
  assert.equal(amount(await request(large), "status"), 4n);
  assert.equal(amount(await summary(), "reserved_payouts"), 0n);
  assert.equal(await mapping("credits", "account", VAULT_ADDRESS), (5_000n * UNIT - payout) + "u64");
  await execute(VAULT, "set_paused", "false");

  // A one-block-old large deposit quote should drift. Price it once more
  // against the current ledger, and confirm only the fresh quote mints shares.
  const quote = async () => {
    const { nav, supply } = await liveQuote();
    return shares * supply / nav;
  };
  const stale = await quote();
  leo("devnode", "advance", "1", "--socket-addr", address);
  assert.notEqual(await quote(), stale);
  await reject(VAULT, "deposit", u128(shares), u128(stale));
  const fresh = await quote();
  await execute(VAULT, "deposit", u128(shares), u128(fresh));
  assert.equal(await view(SHARES, "get_total_supply"), u128(supply - shares + fresh));
  // Bounded calls fix the ALEO input/output. The token must move exactly the
  // newly priced shares, consume only that allowance, and clear the quote.
  const assets = 1_000n * UNIT;
  const minimum = assets * 9_999n / 10_000n;
  await reject(VAULT, "deposit_min", u128(assets), u128(assets));
  const mintQuote = await liveQuote();
  const issued = assets * mintQuote.supply / mintQuote.nav;
  assert(issued > minimum && issued < assets);
  await execute(VAULT, "deposit_min", u128(assets), u128(minimum));
  assert.equal(await view(SHARES, "get_total_supply"), u128(mintQuote.supply + issued));
  assert.equal(await balance(HOLDER), u128(mintQuote.supply + issued - UNIT));
  assert.equal(await mapping(VAULT, "settlement_shares", "true"), null);

  await execute(SHARES, "approve_public", VAULT_ADDRESS, u128(assets));
  await reject(VAULT, "withdraw_at_most", u128(assets / 2n), u128(assets));
  const burnQuote = await liveQuote();
  const burned = (assets * burnQuote.supply + burnQuote.nav - 1n) / burnQuote.nav;
  assert(burned < assets);
  await execute(VAULT, "withdraw_at_most", u128(assets), u128(assets));
  assert.equal(await allowance(), u128(assets - burned));
  assert.equal(await view(SHARES, "get_total_supply"), u128(burnQuote.supply - burned));
  assert.equal(await balance(HOLDER), u128(burnQuote.supply - burned - UNIT));
  assert.equal(await mapping(VAULT, "settlement_shares", "true"), null);
  assert.equal(await mapping("credits", "account", VAULT_ADDRESS), (5_000n * UNIT - payout + shares) + "u64");
  // The original exact-share path also remains usable with a fresh quote.
  await execute(SHARES, "approve_public", VAULT_ADDRESS, u128(UNIT));
  const immediate = await liveQuote();
  const proceeds = UNIT * immediate.nav / immediate.supply;
  const priorCash = amount(await summary(), "vault_cash");
  await execute(VAULT, "withdraw_immediate", u128(UNIT), u128(proceeds));
  assert.equal(await allowance(), u128(assets - burned));
  assert.equal(await view(SHARES, "get_total_supply"), u128(immediate.supply - UNIT));
  assert.equal(await mapping("credits", "account", VAULT_ADDRESS), (priorCash - proceeds) + "u64");

  // Cancelling a middle entry must preserve FIFO order and the independent
  // per-owner history. An out-of-order keeper must not burn any escrow.
  await execute(SHARES, "approve_public", VAULT_ADDRESS, u128(3n * UNIT));
  for (const id of ["30field", "31field", "32field"]) {
    await execute(VAULT, "request_withdraw", u128(UNIT), "0u128", id);
  }
  await execute(VAULT, "cancel_withdraw", "31field", u128(UNIT));
  assert.equal(await mapping(VAULT, "next_request", "30field"), "32field");
  assert.equal(await mapping(VAULT, "prev_request", "32field"), "30field");
  assert.match(await request("32field"), /previous_id:\s*31field/);
  await reject(VAULT, "fund_withdrawal", "32field", u128(UNIT));
  await execute(VAULT, "cancel_withdraw", "30field", u128(UNIT));
  assert.equal(await mapping(VAULT, "queue_head", "true"), "32field");
  await execute(VAULT, "cancel_withdraw", "32field", u128(UNIT));
  assert.equal(await mapping(VAULT, "queue_tail", "true"), "0field");
  assert.equal(await balance(VAULT_ADDRESS), u128(UNIT));

  // Let a retirement quote age by one block. The native residual rule must
  // still release the full bond, and the retiring funds must remain in NAV.
  await execute(VAULT, "retire", "'shield_stake_b_test_v1'");
  const lastBond = amount(await view("shield_stake_b_test_v1", "get_staking_details"), "bonded");
  leo("devnode", "advance", "1", "--socket-addr", address);
  await execute(VAULT, "exit_retired", "'shield_stake_b_test_v1'", u128(lastBond));
  const exited = await view("shield_stake_b_test_v1", "get_staking_details");
  assert.equal(amount(exited, "bonded"), 0n);
  assert(amount(exited, "unbonding") >= lastBond);
  assert(amount(await summary(), "total_allocated") >= lastBond);
  await reject(VAULT, "retire", "'shield_stake_b_test_v1'");
  console.log("Local staking lifecycle passed. Queued payout in microcredits", String(payout));
}

function stop() {
  devnode?.kill("SIGTERM");
  rmSync(cwd, { recursive: true, force: true });
}
process.once("SIGINT", () => { stop(); process.exit(130); });
process.once("SIGTERM", () => { stop(); process.exit(143); });
try { await run(); }
catch (error) {
  console.error(safe(error.stack), safe(logs).slice(-700));
  process.exitCode = 1;
}
finally { stop(); }
