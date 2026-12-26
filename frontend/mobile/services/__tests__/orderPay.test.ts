/** Paying an order for naira once, also when the answer gets lost or the app is closed in between. */
import { Keypair, Networks, TransactionBuilder, type Transaction } from '@stellar/stellar-sdk';

const mockKey = Keypair.random();
jest.mock('../../lib/activity', () => ({ getFeePayerAddress: async () => mockKey.publicKey(), fetchContractAssetBalance: async () => 0 }));
jest.mock('../../lib/walletStore', () => ({ getWalletAddress: async () => null, getSignerSecret: async () => mockKey.secret(), getPasskeyId: async () => 'AAAA' }));
jest.mock('../../lib/passkey', () => ({ requirePasskey: async () => {}, assertWithPrf: jest.fn() }));

import { hydrateNetwork } from '../../lib/network';
import { deviceStore } from '../../shared/lib/deviceStore';
import * as orders from '../orderPay';
import { keepTrade, sentTrade } from '../unconfirmed';
import { catchAll } from '../testing/http';

const to = Keypair.random().publicKey();
const order = (orderId: string, kind: orders.OrderKind = 'airtime') => ({ kind, orderId, network: 'testnet' as const, to, amount: '25', deploy: jest.fn() as never, veilFee: null });
const seconds = () => Math.floor(Date.now() / 1000);

let posted: Transaction[];
let answer: number;
let node: string | null;
let payments: object[] | null;
let stop: () => void;
beforeAll(() => hydrateNetwork());
beforeEach(() => {
  for (const key of deviceStore.keys()) deviceStore.remove(key);
  [posted, answer, node, payments] = [[], 200, null, []];
  stop = catchAll(async ({ method, url, body }) => {
    if (method === 'POST' && url.endsWith('/transactions')) {
      const tx = TransactionBuilder.fromXDR(new URLSearchParams(body ?? '').get('tx')!, Networks.TESTNET) as Transaction;
      posted.push(tx);
      return { status: answer, body: JSON.stringify(answer === 200 ? { hash: tx.hash().toString('hex') } : { extras: { result_codes: { transaction: 'tx_insufficient_balance' } } }) };
    }
    if (url.includes('/payments')) return payments ? { status: 200, body: JSON.stringify({ _links: {}, _embedded: { records: payments } }) } : { status: 504, body: '{}' };
    if (url.includes('/transactions/')) return { status: 404, body: '{"status":404,"title":"Resource Missing"}' };
    if (url.includes('/accounts/')) {
      const id = url.split('/accounts/')[1].slice(0, 56);
      return { status: 200, body: JSON.stringify({ id, account_id: id, sequence: '1', balances: [{ asset_type: 'native', balance: '500.0000000', buying_liabilities: '0.0000000', selling_liabilities: '0.0000000' }], signers: [], thresholds: {}, flags: {}, data: {}, data_attr: {}, subentry_count: 0 }) };
    }
    const asked = (body?.startsWith('{') ? JSON.parse(body) : {}) as { id?: number; method?: string };
    if (asked.method === 'getTransaction' && node) return { status: 200, body: JSON.stringify({ jsonrpc: '2.0', id: asked.id, result: { status: node, latestLedgerCloseTime: String(seconds() + 600) } }) };
    return { status: 504, body: '{}' };
  });
});
afterEach(() => stop());

it('a payment that is not confirmed holds back every other of its kind until it is known', async () => {
  answer = 504;
  const lost = await orders.payOrder(order('one'));
  expect(lost).toEqual({ is: 'not-yet', hash: posted[0].hash().toString('hex') });
  answer = 200;
  await expect(orders.payOrder(order('one'))).rejects.toThrow(orders.ORDER_IN_DOUBT);
  await expect(orders.payOrder(order('two'))).rejects.toThrow(orders.ORDER_IN_DOUBT);
  expect(await orders.settleOrder('airtime')).toMatchObject({ is: 'not-yet', orderId: 'one' });
  expect(posted).toHaveLength(1);
});

it('one that went through is told until it is written down, and the same order is not paid again', async () => {
  answer = 504;
  await orders.payOrder(order('one'));
  [answer, node] = [200, 'SUCCESS'];
  const hash = posted[0].hash().toString('hex');
  expect(await orders.settleOrder('airtime')).toEqual({ is: 'went-through', orderId: 'one', hash });
  expect(await orders.payOrder(order('one'))).toEqual({ is: 'went-through', hash });
  expect(posted).toHaveLength(1);
  await orders.orderNoted('airtime', hash);
  expect(await orders.settleOrder('airtime')).toEqual({ is: 'nothing' });
});

it('one that never went in may be paid again, and a no of the network keeps nothing', async () => {
  answer = 504;
  await orders.payOrder(order('one'));
  [answer, node] = [400, 'NOT_FOUND'];
  await expect(orders.payOrder(order('one'))).rejects.toThrow();
  expect(posted).toHaveLength(2);
  expect(deviceStore.keys()).toEqual([]);
});

it('signs the fee that was shown and no other, and still knows it when the answer got lost', async () => {
  const fee = { amount: '0.0924112', assetCode: 'XLM', assetIssuer: null, destination: Keypair.random().publicKey() };
  const pay = { ...order('one', 'cashout') };
  const hash = () => posted[posted.length - 1].hash().toString('hex');
  expect(await orders.payOrder({ ...pay, veilFee: fee })).toEqual({ is: 'went-through', hash: hash(), fee: '0.0924112' });
  expect(posted[0].operations).toMatchObject([{ amount: '25.0000000', destination: to }, { amount: '0.0924112', destination: fee.destination }]);
  await orders.orderNoted('cashout', hash());
  // Shown none: none is signed.
  expect(await orders.payOrder({ ...pay, veilFee: null })).toEqual({ is: 'went-through', hash: hash() });
  expect(posted[1].operations).toHaveLength(1);
  await orders.orderNoted('cashout', hash());
  [answer, node] = [504, 'SUCCESS'];
  await orders.payOrder({ ...pay, veilFee: fee });
  expect(await orders.settleOrder('cashout')).toMatchObject({ is: 'went-through', orderId: 'one', fee: '0.0924112' });
});

it('sends nothing for an order whose time ran out while the passkey was asked for', async () => {
  await expect(orders.payOrder({ ...order('one', 'cashout'), before: Date.now() - 1 })).rejects.toThrow(orders.TOO_LATE);
  expect(posted).toHaveLength(0);
  expect(await orders.settleOrder('cashout')).toEqual({ is: 'nothing' });
  expect(await orders.payOrder({ ...order('one', 'cashout'), before: Date.now() + 60_000 })).toMatchObject({ is: 'went-through' });
});

it('looks in the ledger for the payment of an order that has none written down', async () => {
  const me = mockKey.publicKey();
  const at = (ago: number) => new Date(Date.now() - ago).toISOString();
  const since = Date.now() - 600_000;
  const pay = (more: object) => ({ type: 'payment', from: me, to, transaction_hash: 'aa', created_at: at(300_000), transaction_successful: true, ...more });
  payments = [pay({ from: to, to: me }), pay({ created_at: at(3_600_000) })];
  expect(await orders.paidOnLedger(to, [me], since)).toBeNull();
  payments = [pay({})];
  expect(await orders.paidOnLedger(to, [me], since)).toBe('aa');
  // Out of the wallet's own contract, it is a call.
  payments = [{ type: 'invoke_host_function', transaction_hash: 'bb', created_at: at(1_000), asset_balance_changes: [{ type: 'transfer', from: 'CWALLET', to }] }];
  expect(await orders.paidOnLedger(to, [me, 'CWALLET'], since)).toBe('bb');
  payments = null;
  await expect(orders.paidOnLedger(to, [me], since)).rejects.toBeDefined();
});

it('one that names no last moment is asked about for an hour', () => {
  const start = Date.now();
  keepTrade('testnet', 'G', { hash: 'a'.repeat(64), until: null, what: 'one' }, 'swap');
  const { until } = sentTrade('testnet', 'G', 'swap')!;
  expect(until! - start / 1000).toBeGreaterThan(3_590);
  expect(until! - start / 1000).toBeLessThan(3_610);
});
