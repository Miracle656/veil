/**
 * Activity: its filters, its names, a payment opened, and where a tapped notification
 * leads: to the payment it was about, once.
 */
import { act, byId, draw, press, wordsOf } from '../../kit/testing';

import { Keypair } from '@stellar/stellar-sdk';

import Transactions from '../../../app/transactions';
import { hydrateActivityFeed, movementKey, withVeilFees, type TxRecord } from '../../../lib/activityFeed';
import type { Names } from '../../../lib/activityWords';
import { VEIL_FEE_ACCOUNT } from '../../../lib/platformFee';
import { rememberNotifiedEvent } from '../../../lib/notifiedEvents';
import { BLEND_LENDING_POOLS_TESTNET } from '../../../shared/lib/yield/testnet';
import { Activity } from '../Activity';

let mockParams: Record<string, string | undefined> = {};
const mockDismissTo = jest.fn();
jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual('react');
  const router = { dismissTo: (to: unknown) => mockDismissTo(to), setParams: jest.fn(), back: jest.fn(), canGoBack: () => true };
  return { useRouter: () => router, useFocusEffect: (effect: () => void) => useEffect(() => effect(), [effect]), useLocalSearchParams: () => mockParams };
});
jest.mock('expo-haptics', () => ({ selectionAsync: jest.fn(async () => undefined) }));
jest.mock('expo-status-bar', () => ({ StatusBar: 'StatusBar' }));
jest.mock('react-native-keyboard-controller', () => ({ KeyboardEvents: { addListener: () => ({ remove: () => undefined }) }, useReanimatedKeyboardAnimation: () => ({ height: { value: 0 }, progress: { value: 0 } }) }));
jest.mock('../../../hooks/useReduceMotion', () => ({ useReduceMotion: () => true }));
let mockNetwork = 'testnet';
jest.mock('../../../hooks/useNetwork', () => ({ useNetwork: () => ({ networkName: mockNetwork }) }));
jest.mock('../../../lib/network', () => ({ ...jest.requireActual('../../../lib/network'), getNetworkName: () => mockNetwork }));
jest.mock('../../../hooks/useTheme', () => ({ useTheme: () => ({ isDark: true }) }));
let mockHidden = false;
jest.mock('../../../hooks/useHiddenAmounts', () => ({ useHiddenAmounts: () => ({ hidden: mockHidden }) }));
jest.mock('../../../hooks/useReverseName', () => ({ useReverseName: () => ({ name: null, loading: false }) }));
jest.mock('../../NairaOrderHistory', () => ({ NairaOrderHistory: () => null }));
let mockOrders: unknown[] = [];
const mockAsk = jest.fn();
let mockNow: unknown = null;
jest.mock('../../../lib/nairaOrders', () => ({ ...jest.requireActual('../../../lib/nairaOrders'), getNairaOrders: async () => mockOrders, isNairaOrderAsked: ({ status }: { status: string }) => status !== 'settled', recheckPendingNairaOrders: () => mockAsk(), getNairaOrder: async () => mockNow }));
jest.mock('../../../lib/billOrders', () => ({ getBillOrders: async () => [], isBillOrderAsked: () => false }));
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn(async () => true) }));
const mockMe = Keypair.random().publicKey();
jest.mock('../../../lib/walletStore', () => ({ getWalletAddress: async () => mockMe }));
const mockPage = jest.fn();
jest.mock('../../../lib/horizonActivity', () => ({ loadHorizonActivityPage: (...asked: unknown[]) => mockPage(...asked) }));
let mockNames: Names;
jest.mock('../useNames', () => ({ useNames: () => mockNames }));

const ada = Keypair.random().publicKey();
const now = Math.floor(Date.now() / 1000);
const record = (id: string, more: Partial<TxRecord> = {}): TxRecord => ({ id, type: 'received', amount: '5', asset: 'XLM', counterparty: ada, timestamp: now, hash: `h${id}`, ...more });
const ALL = [
  record('1', { numbered: '7' }),
  record('2', { type: 'sent', amount: '25' }),
  record('3', { type: 'sent', amount: '4', asset: 'USDC', counterparty: BLEND_LENDING_POOLS_TESTNET[0].id }),
  record('4', { type: 'swapped', amount: '10', destAmount: '1.2', destAsset: 'USDC' }),
];

const open = async () => {
  const tree = draw(<Activity />);
  for (let i = 0; i < 3; i++) await act(async () => new Promise((ok) => setTimeout(ok, 5)));
  return tree;
};
const names = (words: string[]) => words.filter((word) => ['Kemi paid you', 'Sent to Ada', 'Put into Yield', 'Swapped'].includes(word));

beforeEach(() => {
  jest.clearAllMocks();
  mockParams = {};
  mockNetwork = 'testnet';
  mockHidden = false;
  mockOrders = [];
  mockNames = { numbered: new Map([['7', 'Kemi']]), people: new Map([[ada, 'Ada']]), own: { wallet: null, account: mockMe }, cashedOutTo: new Set(), orders: new Map(), links: { made: new Set(), taken: new Set() } };
  mockPage.mockResolvedValue({ records: ALL, nextCursor: null });
  act(() => hydrateActivityFeed([]));
});

it('lists everything under its day, by name', async () => {
  const tree = await open();
  const words = wordsOf(tree);
  expect(words).toContain('Today');
  expect(names(words)).toEqual(['Kemi paid you', 'Sent to Ada', 'Put into Yield', 'Swapped']);
  expect(words).toEqual(expect.arrayContaining(['+5', '−25', '−4.00', '+1.20']));
  act(() => tree.unmount());
});

it.each([
  ['Sent', ['Sent to Ada']],
  ['Received', ['Kemi paid you']],
  ['DeFi', ['Put into Yield']],
])('shows with "%s" only those', async (filter, found) => {
  const tree = await open();
  press(tree, `activity-filter-${filter}`);
  expect(names(wordsOf(tree))).toEqual(found);
  act(() => tree.unmount());
});

it('opens a payment: the sum, the whole address, when, and the ledger', async () => {
  const tree = await open();
  press(tree, 'payment-2');
  const words = wordsOf(tree);
  expect(words).toContain('−25');
  expect(words.join('')).toContain(ada);
  expect(words).toContain('See it on Stellar’s ledger');
  act(() => tree.unmount());
});

it('opens a swap with both of its sides', async () => {
  const tree = await open();
  press(tree, 'payment-4');
  expect(wordsOf(tree)).toEqual(expect.arrayContaining(['You gave', '10 XLM', 'XLM to USDC']));
  act(() => tree.unmount());
});

it.each([false, true])('names the fee of the exchange in an opened swap (eye closed: %s)', async (hidden) => {
  mockHidden = hidden;
  mockPage.mockResolvedValue({ records: [record('5', { type: 'swapped', amount: '9.3736', asset: 'USDC', destAmount: '80.6626', destAsset: 'XLM', exchangeFee: { amount: '0.0234', asset: 'USDC' } })], nextCursor: null });
  const tree = await open();
  press(tree, 'payment-5');
  const words = wordsOf(tree);
  expect(words).toEqual(expect.arrayContaining(['You gave', hidden ? '••••' : '9.3736 USDC', 'Exchange fee', hidden ? '••••' : '0.0234 USDC, in what you gave']));
  if (hidden) expect(words.join(' ')).not.toMatch(/9\.37|0\.02|80\.66/);
  act(() => tree.unmount());
});

it('covers every sum with the eye closed, also in an opened one', async () => {
  mockHidden = true;
  const tree = await open();
  press(tree, 'payment-4');
  expect(wordsOf(tree).join(' ')).not.toMatch(/−25|4\.00|1\.20|10 XLM/);
  act(() => tree.unmount());
});

it('does not say "nothing" when it could not be read', async () => {
  mockPage.mockRejectedValue(new Error('network'));
  const tree = await open();
  expect(byId(tree, 'activity-trouble')).toBeDefined();
  expect(wordsOf(tree).join(' ')).not.toContain('Nothing here yet');
  act(() => tree.unmount());
  mockPage.mockResolvedValue({ records: [], nextCursor: null });
  const empty = await open();
  expect(wordsOf(empty).join(' ')).toContain('Nothing here yet');
  act(() => empty.unmount());
});

it('goes on with the older ones, and keeps what is there when they do not come', async () => {
  mockPage.mockResolvedValueOnce({ records: ALL, nextCursor: 'c1' });
  const tree = await open();
  mockPage.mockRejectedValueOnce(new Error('network'));
  await act(async () => press(tree, 'load-older'));
  expect(wordsOf(tree)).toContain('The older ones could not be read just now.');
  expect(names(wordsOf(tree))).toHaveLength(4);
  mockPage.mockResolvedValueOnce({ records: [record('9', { type: 'sent', timestamp: now - 86_400 * 40 })], nextCursor: null });
  await act(async () => press(tree, 'load-older'));
  expect(mockPage).toHaveBeenLastCalledWith(mockMe, 100, 'c1');
  expect(names(wordsOf(tree))).toHaveLength(5);
  expect(byId(tree, 'load-older')).toBeUndefined();
  act(() => tree.unmount());
});

describe('a payment of an order in naira', () => {
  const order = { kind: 'cashout' as const, orderId: 'order-1', amountNGN: 1900, asset: 'usdc', status: 'settled', time: 1, bankName: 'Test Bank', accountName: 'Sample One', txHash: 'hc' };
  const PAID = [
    record('f', { type: 'sent', amount: '0.02', asset: 'USDC', counterparty: VEIL_FEE_ACCOUNT, hash: 'hc' }),
    record('c', { type: 'sent', amount: '1.35', asset: 'USDC', counterparty: Keypair.random().publicKey() }),
  ];
  const given = (more: object = {}) => {
    mockNetwork = 'mainnet';
    mockNames = { ...mockNames, orders: new Map([['hc', { ...order, ...more }]]) };
    mockPage.mockResolvedValue({ records: withVeilFees(PAID), nextCursor: null });
  };

  it('has the fee as Veil’s, with what it was for, in the list and opened', async () => {
    given();
    const tree = await open();
    expect(wordsOf(tree)).toEqual(expect.arrayContaining(['Veil’s fee', '−0.02', 'Sent to cash out', '−1.35']));
    expect(wordsOf(tree).join(' ')).toContain('For the cash-out');
    press(tree, 'payment-f');
    const words = wordsOf(tree);
    expect(words).toEqual(expect.arrayContaining(['What', 'For the cash-out']));
    expect(words.join('')).not.toContain(VEIL_FEE_ACCOUNT);
    act(() => tree.unmount());
  });

  it('opens a cash-out with the naira, the bank, the name, the fee and how it stands', async () => {
    given();
    const tree = await open();
    press(tree, 'payment-c');
    expect(wordsOf(tree)).toEqual(expect.arrayContaining(['How it stands', 'Completed', 'Naira', '₦1,900', 'Bank', 'Test Bank', 'Name', 'Sample One', 'Veil’s fee', '0.02 USDC', 'Reference']));
    // It is over: nobody is asked.
    expect(mockAsk).not.toHaveBeenCalled();
    act(() => tree.unmount());
  });

  it('asks how an open one stands, and says what it hears', async () => {
    given({ status: 'processing' });
    mockNow = { ...order, status: 'settled' };
    mockAsk.mockResolvedValue([]);
    const tree = await open();
    press(tree, 'payment-c');
    expect(wordsOf(tree)).toContain('Pending');
    await act(async () => new Promise((ok) => setTimeout(ok, 5)));
    expect(mockAsk).toHaveBeenCalledTimes(1);
    expect(wordsOf(tree)).toContain('Completed');
    act(() => tree.unmount());
  });

  it('covers the naira and the fee with the eye closed', async () => {
    mockHidden = true;
    given();
    const tree = await open();
    press(tree, 'payment-c');
    expect(wordsOf(tree).join(' ')).not.toMatch(/1,900|0\.02|1\.35/);
    act(() => tree.unmount());
  });

  it('says of airtime the number and the network', async () => {
    given();
    mockNames = { ...mockNames, orders: new Map([['hc', { orderId: 'a', customerRef: 'r', category: 'airtime' as const, provider: 'AIRTEL', identifier: '08020000000', amount: 200, asset: 'usdc', status: 'Settled in treasury', time: 1, txHash: 'hc' }]]) };
    const tree = await open();
    press(tree, 'payment-c');
    expect(wordsOf(tree)).toEqual(expect.arrayContaining(['Airtime', '₦200', 'Completed', 'Number', '0802 000 0000', 'Network', 'Airtel']));
    act(() => tree.unmount());
  });
});

describe('from a notification', () => {
  const sheet = (tree: ReturnType<typeof draw>) => byId(tree, 'payment');

  it('goes from the address in it to Activity, with the event', () => {
    mockParams = { eventId: 'op-1', eventType: 'received' };
    const tree = draw(<Transactions />);
    expect(mockDismissTo).toHaveBeenCalledWith({ pathname: '/activity', params: { eventId: 'op-1', eventType: 'received' } });
    act(() => tree.unmount());
  });

  it('opens the payment it was about, also when that has another id now', async () => {
    mockParams = { eventId: '1', eventType: 'received' };
    const tree = await open();
    expect(sheet(tree)).toBeDefined();
    act(() => tree.unmount());
    rememberNotifiedEvent('w-42', movementKey(ALL[0]));
    mockParams = { eventId: 'w-42', eventType: 'received' };
    const again = await open();
    expect(sheet(again)).toBeDefined();
    act(() => again.unmount());
  });

  it('opens what the transaction is now, when that is no longer the payment it was told as', async () => {
    rememberNotifiedEvent('w-43', movementKey({ ...ALL[3], id: 'w-43', type: 'sent', counterparty: 'the exchange' }));
    mockParams = { eventId: 'w-43', eventType: 'sent' };
    const tree = await open();
    expect(wordsOf(tree)).toEqual(expect.arrayContaining(['You gave', '10 XLM']));
    act(() => tree.unmount());
  });

  it.each([
    ['no event', {}],
    ['an event that is not in the list', { eventId: 'op-9', eventType: 'received' }],
    ['the right event of another kind', { eventId: '1', eventType: 'sent' }],
  ])('shows only the list with %s', async (_case, params) => {
    mockParams = params;
    const tree = await open();
    expect(sheet(tree)).toBeUndefined();
    act(() => tree.unmount());
  });
});

it('leads to the orders in naira only with real money, and only when there are any', async () => {
  const has = async () => {
    const tree = await open();
    const there = !!byId(tree, 'naira-orders');
    act(() => tree.unmount());
    return there;
  };
  mockOrders = [{}];
  expect(await has()).toBe(false);
  mockNetwork = 'mainnet';
  expect(await has()).toBe(true);
  mockOrders = [];
  expect(await has()).toBe(false);
});

it('shows the payments of the spending account while the rest is still read', async () => {
  let whole: (page: unknown) => void = () => undefined;
  mockPage.mockImplementation((...asked: unknown[]) => {
    (asked[3] as { onPayments: (records: TxRecord[]) => void }).onPayments([ALL[1]]);
    return new Promise((ok) => (whole = ok));
  });
  const tree = await open();
  expect(names(wordsOf(tree))).toEqual(['Sent to Ada']);
  await act(async () => whole({ records: ALL, nextCursor: null }));
  expect(names(wordsOf(tree))).toHaveLength(4);
  act(() => tree.unmount());
});
