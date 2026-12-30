#!/usr/bin/env node
/**
 * Checks on Stellar's public ledgers what the README says was built for Full Orbit.
 *
 *   node scripts/check-full-orbit.mjs
 *
 * 1. Every transaction that part of the README links, or contracts-defi/deployments.json
 *    records, is on the ledger, from the hackathon, and ended as we say it did.
 * 2. Each contract runs exactly the bytecode whose hash is in this repository.
 * 3. The price guard on mainnet answers now, and what each of its oracles says.
 *
 * Read-only: no key, nothing to install, nothing sent. Node.js 20.9 or later.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const NET = {
  testnet: { horizon: 'https://horizon-testnet.stellar.org', rpc: 'https://soroban-testnet.stellar.org' },
  mainnet: { horizon: 'https://horizon.stellar.org', rpc: 'https://mainnet.sorobanrpc.com' },
};
/** The first day of the hackathon. */
const OPENED = '2026-12-14';
/** Sent on purpose, to show the agent's wallet refusing on the ledger: a shop off its list, and more than its limit. */
export const REFUSED = [
  'c7dd6d7145d3ad2427bee2eae4c4695c4ed85e4c511463f606da3d547b9e7ead',
  '2981129ac635dbe9ebd72fce66c8f51db5f0682a3c3b28cc0ccdb0e7ad832692',
];
/** How the guard ends an answer. Without agreement it gives no price, and that is what it is for. */
const VERDICTS = { Accepted: 'accepted', TooFewFreshFeeds: 'no price: too few oracles are fresh', FeedsDisagree: 'no price: the oracles disagree' };

const json = (file) => JSON.parse(readFileSync(join(ROOT, file), 'utf8'));

/** The transactions named in the README's Full Orbit part and in the deployment records: hash -> network. */
export function transactionsNamed(readme, deployments) {
  const from = readme.indexOf('\n## Built for Full Orbit');
  const to = readme.indexOf('\n## Live on Stellar mainnet');
  if (from < 0 || to < from) throw new Error('README.md has no part "Built for Full Orbit" before "Live on Stellar mainnet"');
  const found = new Map();
  for (const [, net, hash] of readme.slice(from, to).matchAll(/stellar\.expert\/explorer\/(testnet|public)\/tx\/([0-9a-f]{64})/g)) {
    found.set(hash, net === 'public' ? 'mainnet' : 'testnet');
  }
  const collect = (node, net) => {
    for (const [key, value] of Object.entries(node)) {
      if (value && typeof value === 'object') collect(value, net);
      else if (/(^|_)tx$/.test(key) && /^[0-9a-f]{64}$/.test(value)) found.set(value, net);
    }
  };
  collect(deployments.testnet, 'testnet');
  collect(deployments.mainnet, 'mainnet');
  return found;
}

/** What is wrong with a transaction as Horizon tells it; null when it is as we say. */
export function wrongWith(tx, refused) {
  if (!tx) return 'is not on the ledger';
  if (tx.created_at < OPENED) return `is from before the hackathon (${tx.created_at})`;
  if (!refused) return tx.successful ? null : 'failed';
  if (tx.successful) return 'went through, and should have been refused';
  // Its result: the fee, "failed" (-1), one operation (its number: 24, a contract call), stopped by the contract (-2).
  const result = Buffer.from(tx.result_xdr, 'base64');
  return result.readInt32BE(8) === -1 && result.readInt32BE(20) === 24 && result.readInt32BE(24) === -2 ? null : 'failed for another reason than the contract';
}

// The little XDR a contract is read with, so that nothing has to be installed.

const u32 = (n) => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
};
const text = (s) => Buffer.concat([u32(s.length), Buffer.from(s), Buffer.alloc((4 - (s.length % 4)) % 4)]);
const symbol = (s) => Buffer.concat([u32(15), text(s)]);

/** The 32 bytes inside a C... address. */
export function contractBytes(id) {
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bytes = [];
  let bits = 0;
  let value = 0;
  for (const letter of id) {
    value = ((value << 5) | letters.indexOf(letter)) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((value >> bits) & 255);
    }
  }
  return Buffer.from(bytes.slice(1, 33));
}
const address = (id) => Buffer.concat([u32(1), contractBytes(id)]);

/** An asset as SEP-40 names it: {"Other": "BTC"}, or {"Stellar": "C..."} for a coin on Stellar. */
const assetKey = ({ Stellar, Other }) =>
  Buffer.concat([u32(16), u32(1), u32(2), ...(Stellar ? [symbol('Stellar'), u32(18), address(Stellar)] : [symbol('Other'), symbol(Other)])]);

/** JSON from a public server; null for 404. Tries again when the server is busy. */
async function get(url, init) {
  for (let tries = 1; ; tries += 1) {
    try {
      const res = await fetch(url, { ...init, signal: AbortSignal.timeout(20_000) });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`answered ${res.status}`);
      return await res.json();
    } catch (error) {
      if (tries === 4) throw new Error(`${new URL(url).host}: ${error.cause?.code ?? error.message}`);
    }
    await new Promise((done) => setTimeout(done, 700 * tries));
  }
}

async function rpc(net, method, params) {
  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method, params });
  const answer = await get(NET[net].rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
  if (!answer?.result) throw new Error(`${new URL(NET[net].rpc).host}: ${answer?.error?.message ?? 'no result'}`);
  return answer.result;
}

/** The SHA-256 of the bytecode a contract runs now, from its instance on the ledger. */
async function runningHash(net, id) {
  const key = Buffer.concat([u32(6), address(id), u32(20), u32(1)]).toString('base64');
  const { entries } = await rpc(net, 'getLedgerEntries', { keys: [key] });
  return entries?.length ? Buffer.from(entries[0].xdr, 'base64').subarray(60, 92).toString('hex') : 'nothing';
}

/** What the guard says of an asset, by its `inspect`. A simulation: no transaction, no fee and no key. */
async function inspect(net, guard, asset) {
  const call = Buffer.concat([
    u32(2), u32(0), Buffer.alloc(32), u32(100), u32(0), u32(1), u32(0), u32(0), u32(1),
    u32(0), u32(24), u32(0), address(guard), text('inspect'), u32(1), assetKey(asset), u32(0), u32(0), u32(0),
  ]);
  const { results, error } = await rpc(net, 'simulateTransaction', { transaction: call.toString('base64') });
  if (error) throw new Error(`the guard: ${error.split('\n')[0]}`);
  return readInspection(Buffer.from(results[0].xdr, 'base64'));
}

/** The verdict in the guard's answer, and the price of each fresh oracle: "Fresh", then an i128 with 14 decimals. */
export function readInspection(answer) {
  const fresh = [];
  for (let at = answer.indexOf('Fresh\0'); at >= 0; at = answer.indexOf('Fresh\0', at + 1)) {
    fresh.push(Number(answer.readBigInt64BE(at + 12) * 2n ** 64n + answer.readBigUInt64BE(at + 20)) / 1e14);
  }
  return { verdict: Object.keys(VERDICTS).find((name) => answer.includes(name)), fresh };
}

async function main() {
  let passed = 0;
  let failed = 0;
  const check = (ok, wrong) => {
    if (ok) passed += 1;
    else {
      failed += 1;
      console.log(`   NOT OK  ${wrong}`);
    }
    return ok;
  };
  const defi = json('contracts-defi/deployments.json');

  const named = [...transactionsNamed(readFileSync(join(ROOT, 'README.md'), 'utf8'), defi)];
  console.log(`1. Transactions named in this repository: ${named.length}`);
  const count = { testnet: 0, mainnet: 0, refused: 0 };
  for (let i = 0; i < named.length; i += 8) {
    await Promise.all(
      named.slice(i, i + 8).map(async ([hash, net]) => {
        const refused = REFUSED.includes(hash);
        const wrong = wrongWith(await get(`${NET[net].horizon}/transactions/${hash}`), refused);
        if (check(!wrong, `${net} ${hash} ${wrong}`)) count[refused ? 'refused' : net] += 1;
      }),
    );
  }
  console.log(`   went through, since ${OPENED}: ${count.testnet} on testnet, ${count.mainnet} on mainnet`);
  if (count.refused) console.log(`   refused on testnet, as they should be: ${count.refused}`);

  const wasm = json('contracts-defi/expected-hashes.json').wasm;
  const v2 = json('contracts-v2/deployments.json').testnet;
  const contracts = [
    ['mainnet', 'price guard 0.4.0', defi.mainnet.price_guard, wasm['veil_price_guard.wasm']],
    ['testnet', 'price guard 0.4.0', defi.testnet.price_guard, wasm['veil_price_guard.wasm']],
    ...defi.testnet.previous.map((old) => ['testnet', `price guard ${old.registry_version}`, old.price_guard, old.price_guard_wasm_sha256]),
    ...Object.entries(defi.testnet.perps.markets).map(([coin, market]) => ['testnet', `perps market ${coin}`, market.contract, wasm['veil_perps.wasm']]),
    ['testnet', "agent's list of shops", v2.recipient_allowlist_policy, v2.recipient_allowlist_policy_wasm_hash],
  ];
  console.log(`\n2. Contracts, and whether each runs the bytecode recorded here: ${contracts.length}`);
  for (const [net, name, id, hash] of contracts) {
    const running = await runningHash(net, id);
    if (check(running === hash, `${net} ${name} ${id} runs ${running}, not ${hash}`)) console.log(`   same  ${net}  ${name.padEnd(21)}  ${id}`);
  }

  console.log('\n3. The price guard on mainnet, asked now, in US dollars');
  for (const { asset, sources } of json('contracts-defi/scripts/mainnet-feeds.json')) {
    const coin = asset.Other ?? sources[0].Sep40[1].Other;
    const { verdict, fresh } = await inspect('mainnet', defi.mainnet.price_guard, asset);
    if (check(verdict, `${coin}: the guard does not know it`)) {
      const prices = fresh.map((price) => price.toFixed(price < 10 ? 5 : 2)).join('  ');
      console.log(`   ${coin.padEnd(5)} ${VERDICTS[verdict]}, ${fresh.length} of ${sources.length} oracles fresh and close:  ${prices}`);
    }
  }

  console.log(failed ? `\n${failed} of ${passed + failed} checks FAILED` : `\nAll ${passed} checks passed`);
  process.exitCode = failed ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main().catch((error) => {
    console.error(`\nCould not finish (${error.message}). Try again in a minute.`);
    process.exitCode = 2;
  });
}
