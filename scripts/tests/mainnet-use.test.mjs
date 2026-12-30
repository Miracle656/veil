import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { countUse, FEE_SINCE, USDC_ISSUER, VEIL_FEE_ACCOUNT } from '../mainnet-use.mjs';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

let made = 0;
/** One fee of 0.5 XLM beside one payment, as Horizon tells it. */
const fee = (change = {}) => ({
  type: 'payment',
  to: VEIL_FEE_ACCOUNT,
  from: 'account 1',
  asset_type: 'native',
  amount: '0.5000000',
  created_at: '2026-11-03T10:00:00Z',
  transaction_hash: `transaction ${(made += 1)}`,
  transaction_successful: true,
  transaction: { operation_count: 2 },
  ...change,
});

describe('countUse counts the transactions that carried a fee, and who sent them', () => {
  test('two accounts and three transactions, month by month', () => {
    const records = [
      fee({ created_at: '2026-12-01T00:00:00Z', from: 'account 2' }),
      fee(),
      fee({ created_at: '2026-10-12T00:00:00Z' }),
    ];
    assert.deepEqual(countUse(records), {
      transactions: 3,
      accounts: 2,
      inUsdc: 0,
      returning: 1,
      months: {
        '2026-10': { transactions: 1, accounts: 1 },
        '2026-11': { transactions: 1, accounts: 1 },
        '2026-12': { transactions: 1, accounts: 1 },
      },
    });
  });

  test('an account that comes back in the same month is not a returning one', () => {
    assert.equal(countUse([fee(), fee()]).returning, 0);
  });

  test('a fee in USDC is a payment in USDC, and one in XLM may be a swap', () => {
    const usdc = { asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: USDC_ISSUER, amount: '0.0200000' };
    assert.equal(countUse([fee(), fee(usdc)]).inUsdc, 1);
  });

  test('a transaction with two fees in it is one transaction', () => {
    const once = fee();
    assert.equal(countUse([once, { ...once }]).transactions, 1);
  });

  for (const [what, change] of [
    ['a payment from before the fee began', { created_at: '2026-10-11T23:59:59Z' }],
    ['dust', { amount: '0.0001000' }],
    ['a payment that is alone in its transaction', { transaction: { operation_count: 1 } }],
    ['a payment to somebody else', { to: 'account 2' }],
    ['a transaction that failed', { transaction_successful: false }],
    ['another coin called USDC', { asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: 'somebody' }],
    ['a contract call that pays the same account', { type: 'invoke_host_function' }],
  ]) {
    test(`${what} is not counted`, () => {
      assert.deepEqual(countUse([fee(change)]), { transactions: 0, accounts: 0, inUsdc: 0, returning: 0, months: {} });
    });
  }
});

test('the account, the first day and the smallest fees are the ones the wallet uses', () => {
  const wallet = readFileSync(join(repoRoot, 'frontend/wallet/lib/platformFee.ts'), 'utf8');
  assert.ok(wallet.includes(`VEIL_FEE_ACCOUNT = '${VEIL_FEE_ACCOUNT}'`));
  assert.ok(wallet.includes(`charged this since ${FEE_SINCE}`));
  // 0.15 XLM and 0.02 USDC, in stroops.
  assert.ok(wallet.includes('least: 1_500_000n') && wallet.includes('least: 200_000n'));
});
