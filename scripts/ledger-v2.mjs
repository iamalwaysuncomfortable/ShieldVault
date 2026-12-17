// Run with node scripts/local-ledger.mjs --v2 on a disposable loopback ledger.
import assert from "node:assert/strict";

export async function testConfigurableVault({
  VAULT, SHARES, READER, VAULT_ADDRESS, HOLDER, STAKES, validators,
  UNIT, u128, amount, height, execute, reject, rejectAsGuest, mapping, view, summary, balance, request, advance,
}) {
  assert.equal(validators.length, 5);
  const [a, b, c, d] = STAKES.map(id => "'" + id + "'");
  const [v1, v2, v3, v4, replacement] = validators;
  const stake = 10_000n * UNIT;
  const buffer = 2_000n * UNIT;
  const set = (slot, validator) => execute(VAULT, "set_validator", slot, validator);
  const remove = slot => execute(VAULT, "remove_validator", slot);
  const details = i => view(STAKES[i], "get_staking_details");
  const readSnapshot = async () => {
    const seq = amount(await summary(), "snapshot_id");
    await execute(READER, "check_snapshot", "'" + VAULT + "'", seq + "u64");
  };

  // A configured slot stays in the compact array while moving. Its share of
  // the target remains idle until it is replaced or explicitly removed.
  async function allocations(expected, moving = null) {
    const state = await summary();
    const report = await view(VAULT, "get_strategy_breakdown");
    assert.equal(amount(state, "snapshot_id"), amount(report, "snapshot_id"));
    assert.equal(amount(state, "strategy_count"), BigInt(expected.length));
    const rows = report.split(/\bprogram_name:\s*/).slice(1);
    assert.equal(rows.length, STAKES.length);
    const nav = amount(state, "net_assets");
    const count = BigInt(expected.length);
    const target = nav > buffer ? (nav - buffer) / count : 0n;
    let total = 0n;
    const addresses = new Map();
    for (const [i, row] of rows.entries()) {
      if (i >= expected.length) {
        assert.equal(amount(row, "status"), 0n);
        assert.equal(amount(row, "allocated_assets"), 0n);
        continue;
      }
      const [slot, validator] = expected[i];
      assert.equal(row.split(",")[0].trim(), slot);
      assert.equal(row.match(/\bdestination:\s*(aleo1\w+)/)[1], validator);
      const address = row.match(/\bprogram_address:\s*(aleo1\w+)/)[1];
      addresses.set(slot, address);
      const weight = 10_000n / count + (i === 0 ? 10_000n % count : 0n);
      assert.equal(amount(row, "status"), slot === moving ? 3n : 1n);
      assert.equal(amount(row, "target_weight_bps"), slot === moving ? 0n : weight);
      assert.equal(amount(row, "target_assets"), slot === moving ? 0n : target);
      const allocated = amount(row, "allocated_assets");
      assert.equal(amount(row, "allocation_bps"), allocated * 10_000n / nav);
      total += allocated;
    }
    assert.equal(addresses.size, expected.length);
    assert.equal(new Set(addresses.values()).size, expected.length);
    assert.equal(total, amount(state, "total_allocated"));
    assert.equal(nav, total + amount(state, "vault_cash") - amount(state, "reserved_payouts"));
    return addresses;
  }

  await execute(VAULT, "initialize", v1, u128(UNIT));
  assert.equal(await balance(VAULT_ADDRESS), u128(UNIT));
  const staker = (await allocations([[a, v1]])).get(a);
  await reject(VAULT, "initialize", v1, u128(UNIT));
  await reject(VAULT, "remove_validator", a);
  await reject(VAULT, "set_validator", b, v1);
  await reject(VAULT, "set_validator", b, staker);
  await rejectAsGuest(VAULT, "set_validator", b, v2);
  // The vault owner is not entitled to call the underlying delegator directly.
  await assert.rejects(execute(STAKES[0], "configure", replacement), /Stack (?:evaluation|execution) failed:.*assert\.eq/);
  assert.equal(await mapping(STAKES[0], "configured_validator", "true"), v1);

  // Slots need not be added in order. Removing an early slot must also
  // compact the public rows and leave later slots independently addressable.
  await set(d, v4);
  await rejectAsGuest(VAULT, "remove_validator", d);
  await set(b, v2);
  await allocations([[a, v1], [b, v2], [d, v4]]);
  await set(c, v3);
  const all = await allocations([[a, v1], [b, v2], [c, v3], [d, v4]]);
  await readSnapshot();
  await remove(a);
  await allocations([[b, v2], [c, v3], [d, v4]]);
  await remove(b);
  await remove(c);
  await allocations([[d, v4]]);
  await reject(VAULT, "remove_validator", d);
  await set(a, replacement);
  await remove(d);
  await set(a, v1);
  await allocations([[a, v1]]);

  // A single 10,000 ALEO delegation must fit exactly at 12,000 ALEO NAV.
  const deposit = stake + buffer - UNIT;
  await execute(VAULT, "deposit", u128(deposit), u128(deposit));
  assert.equal(await balance(HOLDER), u128(deposit));
  assert.equal(amount(await summary(), "net_assets"), stake + buffer);
  await reject(VAULT, "allocate", a, replacement, u128(stake));
  await reject(VAULT, "allocate", a, v1, u128(stake + 1n));
  await reject(VAULT, "allocate", b, v2, u128(stake));
  await execute(VAULT, "allocate", a, v1, u128(stake));
  assert.equal(amount(await summary(), "vault_cash"), buffer);
  assert.equal(await mapping("credits", "withdraw", staker), staker);
  await reject(VAULT, "set_validator", a, replacement);
  await rejectAsGuest(VAULT, "unstake", a, u128(stake));
  const quoted = amount(await details(0), "bonded");
  advance(1);
  await execute(VAULT, "unstake", a, u128(quoted));
  const exited = await details(0);
  const released = amount(exited, "unbonding");
  assert.equal(amount(exited, "bonded"), 0n);
  assert(released >= quoted);
  const unlock = Number(amount(exited, "unlock_height"));
  assert.equal(unlock - await height(), 360);
  assert.equal(amount(await summary(), "net_assets"), released + buffer);
  await allocations([[a, v1]], a);
  await reject(VAULT, "set_validator", a, replacement);
  await set(b, v2);
  await allocations([[a, v1], [b, v2]], a);
  await reject(VAULT, "remove_validator", a);
  await reject(VAULT, "unstake", a, u128(stake));
  assert.equal(Number(amount(await details(0), "unlock_height")), unlock);
  await readSnapshot();
  advance(unlock - await height());
  await execute("credits", "claim_unbond_public", staker);
  await reject(VAULT, "set_validator", a, replacement);
  await execute(VAULT, "collect", a, u128(released));
  assert.equal(amount(await summary(), "net_assets"), released + buffer);
  assert.equal(amount(await summary(), "total_allocated"), 0n);
  await reject(VAULT, "set_validator", a, v2);
  await remove(b);
  // The full bond now fits again. A keeper must not front-run the operator
  // and restore the old validator between collection and reassignment.
  await reject(VAULT, "allocate", a, v1, u128(stake));
  await set(a, replacement);
  assert.equal((await allocations([[a, replacement]])).get(a), staker);
  await reject(VAULT, "allocate", a, v1, u128(stake));
  await execute(VAULT, "allocate", a, replacement, u128(stake));
  assert.equal(await mapping("credits", "withdraw", staker), staker);
  assert.match(await mapping("credits", "bonded", staker), new RegExp("validator:\\s*" + replacement));

  // Exercise all four native accounts, then let a depositor's queued exit
  // release the last one. This path must also work outside the first two slots.
  await execute(VAULT, "deposit_min", u128(35_000n * UNIT), u128(1n));
  await set(b, v2);
  await set(c, v3);
  await set(d, v4);
  await reject(VAULT, "allocate", b, v2, u128(12_000n * UNIT));
  for (const [slot, validator] of [[d, v4], [c, v3], [b, v2]]) {
    await execute(VAULT, "allocate", slot, validator, u128(stake));
  }
  await allocations([[a, replacement], [b, v2], [c, v3], [d, v4]]);
  await readSnapshot();
  assert(BigInt((await view(READER, "allocation_assets", d)).replace("u128", "")) >= stake);
  const id = "71field";
  const shares = 9_000n * UNIT;
  await execute(SHARES, "approve_public", VAULT_ADDRESS, u128(shares));
  await execute(VAULT, "request_withdraw", u128(shares), u128(shares), id);
  await reject(VAULT, "fund_withdrawal", id, u128(shares));
  await execute(VAULT, "start_unbond", d, id, u128(3_000n * UNIT));
  await reject(VAULT, "start_unbond", b, id, u128(3_000n * UNIT));
  const pending = await details(3);
  assert.equal(amount(pending, "bonded"), 0n);
  advance(Number(amount(pending, "unlock_height")) - await height());
  await execute("credits", "claim_unbond_public", all.get(d));
  await execute(VAULT, "collect", d, u128(amount(pending, "unbonding")));
  await execute(VAULT, "fund_withdrawal", id, u128(shares));
  const payout = amount(await request(id), "assets");
  assert(payout >= shares);
  assert.equal(amount(await summary(), "reserved_payouts"), payout);
  await execute(VAULT, "claim_withdraw", id, u128(payout));
  assert.equal(amount(await request(id), "status"), 4n);

  // Anyone can send dust to a staker. It remains part of NAV even when
  // unassigned, but it is unavailable to the vault until collected.
  await execute("credits", "transfer_public", all.get(d), "1000000u64");
  await remove(d);
  await allocations([[a, replacement], [b, v2], [c, v3]]);
  assert.equal(await mapping(VAULT, "unassigned_cash", "true"), u128(UNIT));
  const cash = BigInt((await mapping("credits", "account", VAULT_ADDRESS)).replace("u64", ""));
  const state = await summary();
  assert.equal(amount(state, "vault_cash"), cash + UNIT);
  assert.equal(amount(state, "free_cash"), cash - buffer);
  await readSnapshot();
  await set(d, v4);
  await allocations([[a, replacement], [b, v2], [c, v3], [d, v4]]);
  assert.equal(await mapping(VAULT, "unassigned_cash", "true"), u128(0n));
  await remove(d);
  await execute(VAULT, "collect", d, u128(UNIT));
  assert.equal(await mapping(VAULT, "unassigned_cash", "true"), u128(0n));
  assert.equal(await mapping("credits", "account", VAULT_ADDRESS), (cash + UNIT) + "u64");
  console.log("Configurable staking lifecycle passed, including four delegators, validator migration and queued redemption.");
}
