import { act, byId, byLabel, draw, press, SMALL, wordsOf, type Tree } from '../components/kit/testing';

import BuyWithNairaScreen from '../app/buy-ngn';

const mockPush = jest.fn();
const mockReplace = jest.fn();
let mockNetwork = 'mainnet';
jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual('react');
  const router = { push: (...a: unknown[]) => mockPush(...a), replace: (...a: unknown[]) => mockReplace(...a), back: jest.fn(), canGoBack: () => true };
  return { useRouter: () => router, useFocusEffect: (effect: () => void) => useEffect(effect, [effect]) };
});
jest.mock('expo-haptics', () => ({ selectionAsync: jest.fn(async () => undefined) }));
jest.mock('expo-status-bar', () => ({ StatusBar: 'StatusBar' }));
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn(async () => true) }));
jest.mock('react-native-keyboard-controller', () => ({ useReanimatedKeyboardAnimation: () => ({ height: { value: 0 }, progress: { value: 0 } }) }));
jest.mock('../hooks/useReduceMotion', () => ({ useReduceMotion: () => true }));
jest.mock('../hooks/useNetwork', () => ({ useNetwork: () => ({ networkName: mockNetwork }) }));
jest.mock('../hooks/useTheme', () => ({ useTheme: () => ({ isDark: true }) }));
const mockSpending = `G${'A'.repeat(55)}`;
jest.mock('../lib/activity', () => ({ getFeePayerAddress: async () => mockSpending }));
const mock = {
  getOnrampRate: jest.fn(),
  createOnrampOrder: jest.fn(),
  getOnrampStatus: jest.fn(),
  loadOnrampOrder: jest.fn(),
  forgetOnrampOrder: jest.fn(),
  rememberOnrampOrder: jest.fn(),
  isNairaVerified: jest.fn(),
  isNairaKycMismatch: jest.fn(),
};
jest.mock('../lib/onramp', () => {
  const real = jest.requireActual('../lib/onramp');
  const names = ['getOnrampRate', 'createOnrampOrder', 'getOnrampStatus', 'loadOnrampOrder', 'forgetOnrampOrder', 'rememberOnrampOrder', 'isNairaVerified', 'isNairaKycMismatch'];
  return { ...real, getCustomerRef: async () => 'veil_customer', setNairaKycMismatch: jest.fn(async () => undefined), ...Object.fromEntries(names.map((name) => [name, (...args: unknown[]) => (mock as Record<string, jest.Mock>)[name](...args)])) };
});
jest.mock('../lib/nairaOrders', () => ({ ...jest.requireActual('../lib/nairaOrders'), saveNairaOrder: jest.fn(async () => undefined), updateNairaOrder: jest.fn(async () => undefined), getNairaOrder: jest.fn(async () => null) }));

const order = (more: object = {}) => ({
  orderId: 'order-1234567890-abcd',
  customerRef: 'veil_customer',
  amountNgn: 5000,
  amountStableCoin: 27.7778,
  accountNumber: '0123456789',
  accountName: 'Partner Ltd',
  bankName: 'Wema Bank',
  status: 'initiated',
  rate: 180,
  expiresAt: new Date(Date.now() + 20 * 60_000).toISOString(),
  ...more,
});
let tree: Tree;
const settle = async () => {
  for (let i = 0; i < 4; i++) await act(async () => new Promise((ok) => setTimeout(ok, 4)));
};
const show = async (phone?: typeof SMALL) => {
  tree = draw(<BuyWithNairaScreen />, phone);
  await settle();
};
const has = (words: string) => wordsOf(tree).join(' ').includes(words);

beforeEach(() => {
  mockNetwork = 'mainnet';
  for (const one of [...Object.values(mock), mockPush, mockReplace]) one.mockReset();
  mock.getOnrampRate.mockResolvedValue(180);
  mock.createOnrampOrder.mockResolvedValue(order());
  mock.getOnrampStatus.mockResolvedValue({ status: 'initiated' });
  mock.loadOnrampOrder.mockResolvedValue(null);
  mock.isNairaVerified.mockResolvedValue(true);
  mock.isNairaKycMismatch.mockResolvedValue(false);
  mock.forgetOnrampOrder.mockResolvedValue(undefined);
  mock.rememberOnrampOrder.mockResolvedValue(undefined);
});
afterEach(() => act(() => tree.unmount()));

it('on the test network has no form, only the way to the real one', async () => {
  mockNetwork = 'testnet';
  await show();
  expect(byId(tree, 'buy-real-money')).toBeTruthy();
  expect(mock.getOnrampRate).not.toHaveBeenCalled();
});

it('goes from an amount to the account to pay into, which can be copied', async () => {
  await show(SMALL);
  expect(byLabel(tree, 'Type an amount')).toBeTruthy();
  press(tree, '₦5,000');
  await settle();
  expect(has('27.7778 XLM')).toBe(true);
  press(tree, 'buy-continue');
  await settle();
  press(tree, 'buy-get-details');
  await settle();
  expect(mock.createOnrampOrder).toHaveBeenCalledWith({ customerRef: 'veil_customer', amountStableCoin: 27.7777778, walletAddress: mockSpending, rate: 180, coin: 'xlm' });
  expect(has('0123456789')).toBe(true);
  expect(has('Your bank will show the name Partner Ltd.')).toBe(true);
  press(tree, 'buy-paid');
  await settle();
  expect(mock.rememberOnrampOrder).toHaveBeenLastCalledWith(expect.objectContaining({ paidClaimed: true }));
  expect(byId(tree, 'buy-waiting')).toBeTruthy();
  press(tree, 'buy-not-paid');
  await settle();
  expect(byId(tree, 'buy-pay')).toBeTruthy();
});

it('shows no price that was not read', async () => {
  mock.getOnrampRate.mockRejectedValue(new Error('no'));
  await show();
  press(tree, '₦5,000');
  await settle();
  expect(byId(tree, 'buy-you-get')).toBeUndefined();
  expect(byId(tree, 'rate-failed')).toBeTruthy();
});

it('says what came in by the order itself, also after the app was closed', async () => {
  mock.loadOnrampOrder.mockResolvedValue(order({ paidClaimed: true }));
  mock.getOnrampStatus.mockResolvedValue({ status: 'settled' });
  await show();
  expect(byId(tree, 'buy-done')).toBeTruthy();
  expect(has('27.7778 XLM')).toBe(true);
});

it('says loudly not to pay into an account whose time is over', async () => {
  mock.loadOnrampOrder.mockResolvedValue(order({ expiresAt: new Date(Date.now() + 400).toISOString() }));
  await show();
  await act(async () => new Promise((ok) => setTimeout(ok, 1700)));
  expect(has('Do not send money to 0123456789, Wema Bank, any more.')).toBe(true);
});

it('does not send somebody round in a circle whose NIN belongs to another reference', async () => {
  mock.isNairaKycMismatch.mockResolvedValue(true);
  await show();
  expect(byId(tree, 'buy-stranded')).toBeTruthy();
  expect(byId(tree, 'buy-reference')).toBeTruthy();
  expect(mockReplace).not.toHaveBeenCalled();
});

it('asks somebody who was never checked to be checked first', async () => {
  mock.isNairaVerified.mockResolvedValue(false);
  await show();
  expect(mockReplace).toHaveBeenCalledWith(expect.objectContaining({ pathname: '/verify' }));
});
