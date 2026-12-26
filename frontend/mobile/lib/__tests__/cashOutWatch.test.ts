const mockFire = jest.fn();
const mockStatus = jest.fn();
jest.mock('../notifications', () => ({ NOTIFICATION_ROUTE: '/transactions', fireCashOutNotification: (...a: unknown[]) => mockFire(...a) }));
jest.mock('../offramp', () => ({
  ...jest.requireActual('../offramp'),
  getOrderStatus: (...a: unknown[]) => mockStatus(...a),
  activeOrder: async () => ({ id: 'on-the-page' }),
}));
jest.mock('../onramp', () => ({ ...jest.requireActual('../onramp'), getOnrampStatus: jest.fn() }));

import AsyncStorage from '@react-native-async-storage/async-storage';

import { checkCashOuts } from '../cashOutWatch';
import { getNairaOrder, saveNairaOrder } from '../nairaOrders';

const says = (status: string) => mockStatus.mockResolvedValue({ id: 'x', status, amountNGN: 1, amountStableCoin: 1 });
const paid = (orderId = 'on-the-page') => saveNairaOrder({ kind: 'cashout', orderId, amountNGN: 1, status: 'initiated', txHash: 'aa', readToken: 'tok' });

beforeEach(async () => {
  await AsyncStorage.clear();
  mockFire.mockReset().mockResolvedValue(undefined);
  mockStatus.mockReset();
});

it('tells once that the USDC is being sent back, and goes on asking until it is back', async () => {
  await paid();
  says('refund_pending');
  expect(await checkCashOuts()).toBe(1);
  expect(mockFire).toHaveBeenLastCalledWith('returning', '/cash-out');
  expect(await checkCashOuts()).toBe(0);
  expect(mockStatus).toHaveBeenLastCalledWith('on-the-page', 'tok');
  says('refunded (failed)');
  expect(await checkCashOuts()).toBe(1);
  expect(mockFire).toHaveBeenLastCalledWith('returned', '/cash-out');
  mockStatus.mockClear();
  expect(await checkCashOuts()).toBe(0);
  expect(mockStatus).not.toHaveBeenCalled();
});

it('says that the bank was told to pay, which may be the last word, and says when the naira are there', async () => {
  await paid('another');
  says('disbursed');
  expect(await checkCashOuts()).toBe(1);
  expect(mockFire).toHaveBeenLastCalledWith('sent', '/transactions');
  expect(await checkCashOuts()).toBe(0);
  says('settled');
  expect(await checkCashOuts()).toBe(1);
  expect(mockFire).toHaveBeenCalledTimes(2);
  expect(mockFire).toHaveBeenLastCalledWith('paid', '/transactions');
});

it('says nothing about an order that nobody paid', async () => {
  await saveNairaOrder({ kind: 'cashout', orderId: 'unpaid', amountNGN: 1, status: 'initiated', readToken: 'tok' });
  says('expired (timeout)');
  expect(await checkCashOuts()).toBe(0);
  expect((await getNairaOrder('cashout', 'unpaid'))?.status).toBe('expired (timeout)');
});
