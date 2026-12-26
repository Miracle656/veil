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
jest.mock('react-native-keyboard-controller', () => ({ KeyboardEvents: { addListener: () => ({ remove: () => undefined }) }, useReanimatedKeyboardAnimation: () => ({ height: { value: 0 }, progress: { value: 0 } }) }));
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

const mockArrived = jest.fn();
jest.mock('../services/arrived', () => ({ arrivedForOrder: (...args: unknown[]) => mockArrived(...args) }));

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
  for (const one of [...Object.values(mock), mockPush, mockReplace, mockArrived]) one.mockReset();
  mockArrived.mockResolvedValue(null);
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
  for (const key of ['5', '0', '0', '0']) press(tree, `key-${key}`);
  await settle();
  // Never more is said than comes.
  expect(has('27.77 XLM')).toBe(true);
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

it('types the naira on the keys of Veil', async () => {
  await show();
  for (const key of ['7', '5', '0', '0']) press(tree, `key-${key}`);
  expect(byLabel(tree, 'Amount: ₦7,500')).toBeTruthy();
});

it('says that the XLM arrived when the ledger has it, with what came in, also after the app was closed', async () => {
  mock.loadOnrampOrder.mockResolvedValue(order({ paidClaimed: true, rate: 181, madeAt: 1_000 }));
  mock.getOnrampStatus.mockResolvedValue({ status: 'settled' });
  await show();
  expect(byId(tree, 'buy-done')).toBeUndefined();
  expect(byId(tree, 'buy-sent')).toBeTruthy();
  expect(mockArrived).toHaveBeenCalledWith(expect.any(String), mockSpending, 'xlm', 27.7778, 1_000);
  act(() => tree.unmount());

  mockArrived.mockResolvedValue({ amount: 27.5, at: Date.now() });
  await show();
  expect(byId(tree, 'buy-done')).toBeTruthy();
  expect(has('27.50')).toBe(true);
  // The rate of this order, not the one of now.
  expect(has('₦181 for 1 XLM')).toBe(true);
});

it.each([
  ['refund_pending', 'On its way back', 'Your naira are being sent back.'],
  ['cancel_requested', 'Being cancelled', 'Do not send anything to its account any more.'],
  ['processing', 'On its way', 'The order is under way.'],
  ['a word nobody knows', 'Waiting for your transfer', 'Veil asks until it is there.'],
])('%s is told as what it is', async (status, heading, words) => {
  mock.loadOnrampOrder.mockResolvedValue(order({ paidClaimed: true }));
  mock.getOnrampStatus.mockResolvedValue({ status });
  await show();
  expect(byId(tree, 'buy-waiting')).toBeTruthy();
  expect(has(heading)).toBe(true);
  expect(has(words)).toBe(true);
});

it('after a failure says no more than is known, and goes on asking until the naira went back', async () => {
  mock.loadOnrampOrder.mockResolvedValue(order({ paidClaimed: true, status: 'failed', terminalStep: 'failed' }));
  mock.getOnrampStatus.mockResolvedValue({ status: 'failed' });
  await show();
  expect(has('Veil does not know yet what became of it, and keeps asking.')).toBe(true);
  act(() => tree.unmount());
  mock.getOnrampStatus.mockResolvedValue({ status: 'refunded' });
  await show();
  expect(byId(tree, 'buy-returned')).toBeTruthy();
});

it('says what the order came out at when it is not what was typed', async () => {
  mock.createOnrampOrder.mockResolvedValue(order({ amountNgn: 5050 }));
  await show();
  press(tree, '₦5,000');
  await settle();
  press(tree, 'buy-continue');
  await settle();
  press(tree, 'buy-get-details');
  await settle();
  expect(has('The order came out at ₦5,050, not the ₦5,000 you typed.')).toBe(true);
  expect(has('You get, about 27.77 XLM')).toBe(true);
});

it.each([
  ['refund_pending', 'On its way back', 'waiting'],
  ['processing', 'On its way', 'waiting'],
])('a transfer that was seen (%s) is never called unseen, however long it takes', async (status, heading) => {
  mock.loadOnrampOrder.mockResolvedValue(order({ paidClaimed: true, expiresAt: new Date(Date.now() - 3_600_000).toISOString() }));
  mock.getOnrampStatus.mockResolvedValue({ status });
  await show();
  expect(has(heading)).toBe(true);
  expect(wordsOf(tree).join(' ')).not.toMatch(/not seen|Not seen|Not confirmed/);
  const asked = mock.getOnrampStatus.mock.calls.length;
  await act(async () => new Promise((ok) => setTimeout(ok, 1200)));
  expect(has(heading)).toBe(true);
  expect(mock.getOnrampStatus.mock.calls.length).toBeGreaterThanOrEqual(asked);
});

it('an order that nobody called paid is shown again after its time, and goes on when the transfer is found', async () => {
  const late = order({ expiresAt: new Date(Date.now() - 3_600_000).toISOString() });
  mock.loadOnrampOrder.mockResolvedValue(late);
  await show();
  expect(byId(tree, 'buy-expired')).toBeTruthy();
  expect(byId(tree, 'buy-pay')).toBeUndefined();
  act(() => tree.unmount());
  mock.getOnrampStatus.mockResolvedValue({ status: 'processing' });
  await show();
  expect(has('On its way')).toBe(true);
  act(() => tree.unmount());
  mock.getOnrampStatus.mockResolvedValue({ status: 'settled' });
  await show();
  expect(byId(tree, 'buy-sent')).toBeTruthy();
  act(() => tree.unmount());
  mock.getOnrampStatus.mockResolvedValue({ status: 'refunded' });
  await show();
  expect(byId(tree, 'buy-returned')).toBeTruthy();
});

it('when the server says that the time is over, asks whether the transfer was sent', async () => {
  mock.loadOnrampOrder.mockResolvedValue(order());
  mock.getOnrampStatus.mockResolvedValue({ status: 'expired' });
  await show();
  expect(byId(tree, 'buy-expired')).toBeTruthy();
  expect(byId(tree, 'buy-sent-already')).toBeTruthy();
});

it('a failed order whose naira are being sent back says so', async () => {
  mock.loadOnrampOrder.mockResolvedValue(order({ paidClaimed: true, status: 'failed', terminalStep: 'failed' }));
  mock.getOnrampStatus.mockResolvedValue({ status: 'refund_pending' });
  await show();
  expect(has('Your naira are being sent back.')).toBe(true);
  expect(has('Veil does not know yet what became of it')).toBe(false);
});

it('looks again for a transfer that was not seen', async () => {
  mock.loadOnrampOrder.mockResolvedValue(order({ paidClaimed: true, terminalStep: 'unconfirmed', expiresAt: new Date(Date.now() - 3_600_000).toISOString() }));
  await show();
  expect(byId(tree, 'buy-unconfirmed')).toBeTruthy();
  mock.getOnrampStatus.mockResolvedValue({ status: 'settled' });
  press(tree, 'buy-look-again');
  await settle();
  expect(byId(tree, 'buy-sent')).toBeTruthy();
});

it('says loudly not to pay into an account whose time is over', async () => {
  mock.loadOnrampOrder.mockResolvedValue(order({ expiresAt: new Date(Date.now() + 400).toISOString() }));
  await show();
  await act(async () => new Promise((ok) => setTimeout(ok, 1700)));
  expect(has('Do not send money to 0123456789, Wema Bank, any more.')).toBe(true);
  // The clock of the phone says that the time is over. Whether a transfer is on its way, only the person knows.
  press(tree, 'buy-sent-already');
  await settle();
  expect(byId(tree, 'buy-late')).toBeTruthy();
  expect(mock.rememberOnrampOrder).toHaveBeenLastCalledWith(expect.objectContaining({ paidClaimed: true }));
});

it('does not send somebody round in a circle whose NIN belongs to another reference', async () => {
  mock.isNairaKycMismatch.mockResolvedValue(true);
  await show();
  expect(byId(tree, 'buy-stranded')).toBeTruthy();
  expect(byId(tree, 'naira-reference')).toBeTruthy();
  expect(mockReplace).not.toHaveBeenCalled();
});

it('asks somebody who was never checked to be checked first', async () => {
  mock.isNairaVerified.mockResolvedValue(false);
  await show();
  expect(mockReplace).toHaveBeenCalledWith(expect.objectContaining({ pathname: '/verify' }));
});
