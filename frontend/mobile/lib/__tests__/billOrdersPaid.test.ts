import AsyncStorage from '@react-native-async-storage/async-storage';

import { BILL_ASKED_FOR_MS, forgetBillOrder, getBillOrder, getBillOrders, isBillOrderAsked, noteBillPaid, recheckPendingBillOrders, saveBillOrder, updateBillOrderStatus } from '../billOrders';

const order = (orderId: string, more: object = {}) => ({ orderId, customerRef: 'ref', category: 'airtime' as const, provider: 'MTN', identifier: '08030000000', amount: 500, amountCrypto: 0.3448276, asset: 'usdc', status: 'pending', time: Date.now(), ...more });
const says = (status: string) => async (customerRef: string, orderId: string) => ({ orderId, customerRef, status, billCategory: 'airtime', amountNgn: 500, amountStableCoin: 0.3448276, wallet: '', description: '' });

beforeEach(async () => {
  await AsyncStorage.clear();
});

it('keeps the payment with the order, and the fee that was signed with it', async () => {
  await saveBillOrder(order('a'));
  await noteBillPaid('a', 'hash', 0.05);
  expect(await getBillOrder('a')).toMatchObject({ txHash: 'hash', veilFee: 0.05, status: 'pending' });
});

it('goes on asking about a paid one that failed, until the money is back', async () => {
  await saveBillOrder(order('a'));
  await noteBillPaid('a', 'hash');
  await updateBillOrderStatus('a', 'failed');
  await recheckPendingBillOrders({ getStatusFn: says('refund_pending') });
  expect((await getBillOrder('a'))!.status).toBe('refund_pending');
  await recheckPendingBillOrders({ getStatusFn: says('refunded (failed)') });
  const back = (await getBillOrder('a'))!;
  expect(back.status).toBe('refunded (failed)');
  expect(back.endedAt).toEqual(expect.any(Number));
  expect(isBillOrderAsked(back)).toBe(false);
});

it('asks about a failed one for two weeks, and not at all when nothing was paid from here', () => {
  const failed = { ...order('a', { status: 'failed' }), txHash: 'hash' };
  expect(isBillOrderAsked(failed)).toBe(true);
  expect(isBillOrderAsked(failed, failed.time + BILL_ASKED_FOR_MS)).toBe(false);
  expect(isBillOrderAsked(order('a', { status: 'failed' }))).toBe(false);
});

it('lets go of an order that was never paid', async () => {
  await saveBillOrder(order('a'));
  await saveBillOrder(order('b'));
  await forgetBillOrder('a');
  expect((await getBillOrders()).map((one) => one.orderId)).toEqual(['b']);
});

it('an order that is made and paid while others are asked about is kept', async () => {
  await saveBillOrder(order('old'));
  await recheckPendingBillOrders({
    getStatusFn: async (ref, id) => {
      await saveBillOrder(order('new'));
      await noteBillPaid('new', 'hash');
      return says('completed')(ref, id);
    },
  });
  expect((await getBillOrder('old'))!.status).toBe('completed');
  expect((await getBillOrder('new'))!.txHash).toBe('hash');
});
