import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { REFUSED, contractBytes, readInspection, transactionsNamed, wrongWith } from '../check-full-orbit.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((letter) => letter.repeat(64));
const link = (net, hash) => `[x](https://stellar.expert/explorer/${net}/tx/${hash})`;

describe('transactionsNamed', () => {
  test('takes the Full Orbit part and the records, and nothing from before the hackathon', () => {
    const readme = `# Veil\n## Built for Full Orbit\n${link('testnet', a)} ${link('public', b)}\n## Live on Stellar mainnet\n${link('public', c)}`;
    const records = { testnet: { markets: { XLM: { deploy_tx: d, contract: 'C' } } }, mainnet: {} };
    assert.deepEqual([...transactionsNamed(readme, records)], [[a, 'testnet'], [b, 'mainnet'], [d, 'testnet']]);
  });

  test('does not pass in silence when the README loses that part', () => {
    assert.throws(() => transactionsNamed('# Veil', { testnet: {}, mainnet: {} }), /Built for Full Orbit/);
  });

  test("this repository's README names its transactions, and each refused payment", () => {
    const records = JSON.parse(readFileSync(join(root, 'contracts-defi/deployments.json'), 'utf8'));
    const named = transactionsNamed(readFileSync(join(root, 'README.md'), 'utf8'), records);
    assert.ok(named.size > 50, `only ${named.size}`);
    for (const hash of REFUSED) assert.equal(named.get(hash), 'testnet', hash);
  });
});

describe('wrongWith', () => {
  const created_at = '2026-12-30T10:33:12Z';
  const byContract = 'AAAAAAAARQ7/////AAAAAQAAAAAAAAAY/////gAAAAA=';
  const outOfFee = 'AAAAAAAARQ7/////AAAAAQAAAAAAAAAY////+wAAAAA=';

  test('a transaction that went through, one that is missing, one that is too old', () => {
    assert.equal(wrongWith({ successful: true, created_at }, false), null);
    assert.equal(wrongWith(null, false), 'is not on the ledger');
    assert.match(wrongWith({ successful: true, created_at: '2026-12-01T00:00:00Z' }, false), /before the hackathon/);
    assert.equal(wrongWith({ successful: false, created_at }, false), 'failed');
  });

  test('a refusal counts only when the contract itself stopped the call', () => {
    assert.equal(wrongWith({ successful: false, created_at, result_xdr: byContract }, true), null);
    assert.match(wrongWith({ successful: false, created_at, result_xdr: outOfFee }, true), /another reason/);
    assert.match(wrongWith({ successful: true, created_at }, true), /should have been refused/);
  });
});

test('contractBytes reads the 32 bytes of an address', () => {
  // The first byte says "contract" (2 << 3), the last two are a checksum that is not read here.
  const bytes = Buffer.from(Array.from({ length: 32 }, (_, i) => i * 7));
  const bits = [16, ...bytes, 0, 0].map((byte) => byte.toString(2).padStart(8, '0')).join('');
  const id = bits.match(/.{5}/g).map((five) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'[parseInt(five, 2)]).join('');
  assert.match(id, /^C.{55}$/);
  assert.deepEqual(contractBytes(id), bytes);
});

test('readInspection reads the verdict and the fresh prices', () => {
  const i128 = (value) => {
    const bytes = Buffer.alloc(16);
    bytes.writeBigUInt64BE(value, 8);
    return bytes;
  };
  const tag = Buffer.from([0, 0, 0, 10]);
  const answer = Buffer.concat([Buffer.from('Fresh\0\0\0'), tag, i128(10_918_000_000_000n), Buffer.from('Stale\0\0\0'), tag, i128(9n), Buffer.from('FeedsDisagree\0\0\0')]);
  assert.deepEqual(readInspection(answer), { verdict: 'FeedsDisagree', fresh: [0.10918] });
  assert.equal(readInspection(Buffer.from('UnknownAsset')).verdict, undefined);
});
