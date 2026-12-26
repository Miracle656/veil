const mockFire = jest.fn();
const mockStatus = jest.fn();
jest.mock('../notifications', () => ({ fireTopUpNotification: (...a: unknown[]) => mockFire(...a) }));
jest.mock('../onramp', () => ({ ...jest.requireActual('../onramp'), getBillStatus: (...a: unknown[]) => mockStatus(...a) }));

import AsyncStorage from '@react-native-async-storage/async-storage';

import { noteBillPaid, saveBillOrder } from '../billOrders';
import { checkTopUps } from '../topUpWatch';

const says = (status: string) => mockStatus.mockResolvedValue({ orderId: 'a', status });
const made = () => saveBillOrder({ orderId: 'a', customerRef: 'ref', category: 'airtime', provider: 'MTN', identifier: '08030000000', amount: 500, status: 'pending' });

beforeEach(async () => {
  await AsyncStorage.clear();
  mockFire.mockReset().mockResolvedValue(undefined);
  mockStatus.mockReset();
});

it('tells once that the airtime is sent', async () => {
  await made();
  await noteBillPaid('a', 'hash');
  says('processing');
  expect(await checkTopUps()).toBe(0);
  says('Settled in treasury (completed)');
  expect(await checkTopUps()).toBe(1);
  expect(mockFire).toHaveBeenLastCalledWith('done');
  expect(await checkTopUps()).toBe(0);
});

it('tells that it failed, and later that the money is back', async () => {
  await made();
  await noteBillPaid('a', 'hash');
  says('failed');
  expect(await checkTopUps()).toBe(1);
  expect(mockFire).toHaveBeenLastCalledWith('failed');
  says('refunded (failed)');
  expect(await checkTopUps()).toBe(1);
  expect(mockFire).toHaveBeenLastCalledWith('returned');
});

it('asks and says nothing about an order that nobody paid', async () => {
  await made();
  says('expired');
  expect(await checkTopUps()).toBe(0);
  expect(mockStatus).not.toHaveBeenCalled();
});
