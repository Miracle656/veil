import { Keypair } from '@stellar/stellar-sdk';

let mockSettled: object = { is: 'nothing' };
jest.mock('../orderPay', () => ({ settleOrder: async () => mockSettled }));

import { hydrateNetwork } from '../../lib/network';
import { clearNairaOrders, getNairaOrder, saveNairaOrder } from '../../lib/nairaOrders';
import { arrivedFor, arrivedForOrder, noteArrivals } from '../arrived';
import { catchAll } from '../testing/http';

const me = Keypair.random().publicKey();
const other = Keypair.random().publicKey();
const now = Date.now();
let records: object[] | null;
let stop: () => void;
beforeAll(() => hydrateNetwork());
beforeEach(() => {
  mockSettled = { is: 'nothing' };
  records = [];
  stop = catchAll(async () => (records ? { status: 200, body: JSON.stringify({ _links: {}, _embedded: { records } }) } : { status: 504, body: '{}' }));
});
afterEach(() => stop());

const came = (more: object = {}) => ({ type: 'payment', from: other, to: me, asset_type: 'native', amount: '27.7000000', created_at: new Date(now).toISOString(), transaction_successful: true, ...more });

it('finds what came in for the order, and says how much and when', async () => {
  records = [came({ amount: '3.0000000' }), came()];
  expect(await arrivedFor(me, 'xlm', 27.7777778, now - 60_000)).toEqual({ amount: 27.7, at: now });
});

it('takes the payment that opened the account', async () => {
  records = [came({ type: 'create_account', to: undefined, amount: undefined, account: me, starting_balance: '27.7000000' })];
  expect(await arrivedFor(me, 'xlm', 27.7777778, now - 60_000)).toMatchObject({ amount: 27.7 });
});

it('takes nothing that left, is older, failed, is another coin or another sum', async () => {
  records = [came({ from: me, to: other }), came({ created_at: new Date(now - 3_600_000).toISOString() }), came({ transaction_successful: false }), came({ asset_type: 'credit_alphanum4', asset_code: 'USDC' }), came({ amount: '40.0000000' })];
  expect(await arrivedFor(me, 'xlm', 27.7777778, now - 60_000)).toBeNull();
});

it('does not say that nothing came when the ledger did not answer', async () => {
  records = null;
  await expect(arrivedFor(me, 'xlm', 27.7777778, now)).rejects.toBeDefined();
});

describe('the payment of a purchase', () => {
  const buy = (orderId: string, more: object = {}) => saveNairaOrder({ kind: 'buy', orderId, amountNGN: 5000, amountCrypto: 27.7777778, asset: 'xlm', status: 'completed', time: now - 60_000, ...more });
  const hashOf = async (orderId: string) => (await getNairaOrder('buy', orderId))?.txHash;
  beforeEach(() => clearNairaOrders());

  it('is written down with its order when it is found', async () => {
    await buy('b1');
    records = [came({ transaction_hash: 'h1' })];
    expect(await arrivedForOrder('b1', me, 'xlm', 27.7777778, now - 60_000)).toEqual({ amount: 27.7, at: now });
    expect(await hashOf('b1')).toBe('h1');
  });

  it('is never the payment of another purchase', async () => {
    await buy('b1', { time: now - 60_000 });
    await buy('b2', { time: now - 30_000 });
    // The ledger gives the newest first.
    records = [came({ transaction_hash: 'h2' }), came({ transaction_hash: 'h1', created_at: new Date(now - 40_000).toISOString() })];
    expect(await noteArrivals(me)).toBe(true);
    expect([await hashOf('b1'), await hashOf('b2')]).toEqual(['h1', 'h2']);
    expect(await noteArrivals(me)).toBe(false);
  });

  it('is looked for only when the order says that it was sent', async () => {
    await buy('b1', { status: 'processing' });
    await buy('b2', { status: 'refund completed' });
    records = [came({ transaction_hash: 'h1' })];
    expect(await noteArrivals(me)).toBe(false);
  });
});

it('writes the payment of a cash-out down with it, when nobody had confirmed it before the app was closed', async () => {
  await clearNairaOrders();
  await saveNairaOrder({ kind: 'cashout', orderId: 'c1', amountNGN: 5000, status: 'initiated', time: now - 3_600_000 });
  mockSettled = { is: 'not-yet', orderId: 'c1', hash: 'ab' };
  expect(await noteArrivals(me)).toBe(false);
  mockSettled = { is: 'went-through', orderId: 'c1', hash: 'ab' };
  expect(await noteArrivals(me)).toBe(true);
  expect(await getNairaOrder('cashout', 'c1')).toMatchObject({ txHash: 'ab' });
  expect(await noteArrivals(me)).toBe(false);
});
