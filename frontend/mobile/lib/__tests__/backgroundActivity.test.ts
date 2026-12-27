const mockLoadActivity = jest.fn();
const mockGetWalletAddress = jest.fn();
const mockFire = jest.fn();
const mockStorage = new Map<string, string>();
let mockAppState = 'background';

jest.mock('expo-background-task', () => ({
  BackgroundTaskResult: { Success: 1, Failed: 2 },
  BackgroundTaskStatus: { Restricted: 1, Available: 2 },
  getStatusAsync: jest.fn(),
  registerTaskAsync: jest.fn(),
}));
jest.mock('expo-task-manager', () => ({ defineTask: jest.fn() }));
jest.mock('react-native', () => ({
  Platform: { OS: 'android' },
  AppState: {
    get currentState() {
      return mockAppState;
    },
  },
}));
jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: async (k: string) => mockStorage.get(k) ?? null,
  setItem: async (k: string, v: string) => void mockStorage.set(k, v),
}));
jest.mock('../activityFeed', () => ({
  movementKey: (r: { hash?: string; id: string }) => r.hash ?? r.id,
}));
jest.mock('../horizonActivity', () => ({ loadHorizonActivity: (...a: unknown[]) => mockLoadActivity(...a) }));
jest.mock('../network', () => ({ hydrateNetwork: async () => 'mainnet' }));
jest.mock('../notifications', () => ({ fireTransferNotification: (...a: unknown[]) => mockFire(...a) }));
jest.mock('../walletStore', () => ({ getWalletAddress: () => mockGetWalletAddress() }));

import { checkForNewActivity } from '../backgroundActivity';
import { movementOfEvent } from '../notifiedEvents';
import { __resetNotifiedMovementsForTest } from '../notifiedMovements';
import { VEIL_FEE_ACCOUNT } from '../platformFee';

const received = (hash: string) => ({
  id: `op-${hash}`,
  type: 'received',
  amount: '5',
  asset: 'USDC',
  counterparty: 'GSENDER',
  timestamp: 1,
  hash,
});

/** The payments of this wallet were shown before, and those after the ledger time 0 are news. */
const shownBefore = () => mockStorage.set('veil_notified_since', JSON.stringify({ 'mainnet|CWALLET': 0 }));

beforeEach(() => {
  jest.clearAllMocks();
  mockStorage.clear();
  __resetNotifiedMovementsForTest();
  mockAppState = 'background';
  mockGetWalletAddress.mockResolvedValue('CWALLET');
  mockFire.mockResolvedValue(undefined);
});

it('notifies about a payment that arrived while the app was closed, without the amount', async () => {
  shownBefore();
  mockStorage.set('veil_notified_movements', JSON.stringify(['old']));
  mockLoadActivity.mockResolvedValue([received('new'), received('old')]);

  await expect(checkForNewActivity()).resolves.toBe(1);

  expect(mockFire).toHaveBeenCalledTimes(1);
  expect(mockFire).toHaveBeenCalledWith({ type: 'received', eventId: 'op-new' });
  expect(movementOfEvent('op-new')).toBe('new');
  expect(JSON.parse(mockStorage.get('veil_notified_movements')!)).toEqual(['old', 'new']);
});

it('goes on to the next payment when one cannot be announced', async () => {
  shownBefore();
  mockStorage.set('veil_notified_movements', JSON.stringify(['old']));
  mockLoadActivity.mockResolvedValue([received('second'), received('first'), received('old')]);
  mockFire.mockRejectedValueOnce(new Error('odd id'));

  await expect(checkForNewActivity()).resolves.toBe(1);

  expect(mockFire).toHaveBeenCalledTimes(2);
  expect(mockFire).toHaveBeenLastCalledWith({ type: 'received', eventId: 'op-second' });
  expect(JSON.parse(mockStorage.get('veil_notified_movements')!)).toEqual(['old', 'first', 'second']);
});

it('does not announce the same payment on the next pass', async () => {
  shownBefore();
  mockStorage.set('veil_notified_movements', JSON.stringify(['old']));
  mockLoadActivity.mockResolvedValue([received('new')]);

  await checkForNewActivity();
  await checkForNewActivity();

  expect(mockFire).toHaveBeenCalledTimes(1);
});

it('stays quiet on a fresh install, where all history would look new', async () => {
  mockLoadActivity.mockResolvedValue([received('a'), received('b')]);

  await expect(checkForNewActivity()).resolves.toBe(0);
  expect(mockFire).not.toHaveBeenCalled();
});

it('leaves the foreground to the in-app poll', async () => {
  mockAppState = 'active';
  mockStorage.set('veil_notified_movements', JSON.stringify([]));

  await expect(checkForNewActivity()).resolves.toBe(0);
  expect(mockLoadActivity).not.toHaveBeenCalled();
});

it('does nothing without a wallet', async () => {
  mockGetWalletAddress.mockResolvedValue(null);

  await expect(checkForNewActivity()).resolves.toBe(0);
  expect(mockLoadActivity).not.toHaveBeenCalled();
});

it('does not notify for dust payments (any asset) but still records them as seen', async () => {
  shownBefore();
  mockStorage.set('veil_notified_movements', JSON.stringify(['old']));
  mockLoadActivity.mockResolvedValue([
    { ...received('dust-xlm'), amount: '0', asset: 'XLM', isDust: true },
    { ...received('dust-usdc'), amount: '0', asset: 'USDC', isDust: true },
    received('old'),
  ]);

  await expect(checkForNewActivity()).resolves.toBe(0);
  expect(mockFire).not.toHaveBeenCalled();

  const persisted = JSON.parse(mockStorage.get('veil_notified_movements')!);
  expect(persisted).toEqual(expect.arrayContaining(['old', 'dust-xlm', 'dust-usdc']));

  // Subsequent pass still does not notify
  await expect(checkForNewActivity()).resolves.toBe(0);
  expect(mockFire).not.toHaveBeenCalled();
});

it('notifies for a real payment of 0.0001', async () => {
  shownBefore();
  mockStorage.set('veil_notified_movements', JSON.stringify(['old']));
  mockLoadActivity.mockResolvedValue([
    { ...received('tiny-real'), amount: '0.0001', asset: 'XLM', isDust: false },
    received('old'),
  ]);

  await expect(checkForNewActivity()).resolves.toBe(1);
  expect(mockFire).toHaveBeenCalledTimes(1);
  expect(mockFire).toHaveBeenCalledWith({ type: 'received', eventId: 'op-tiny-real' });
});

it('announces a payment once, and not the fee that went to Veil beside it', async () => {
  shownBefore();
  mockStorage.set('veil_notified_movements', JSON.stringify(['an-older-one']));
  const sent = { ...received('paid'), type: 'sent' as const };
  mockLoadActivity.mockResolvedValue([sent, { ...sent, id: 'op-fee', hash: 'paid-fee', amount: '0.02', counterparty: VEIL_FEE_ACCOUNT }]);

  await expect(checkForNewActivity()).resolves.toBe(1);
  expect(mockFire).toHaveBeenCalledWith({ type: 'sent', eventId: sent.id });
});

it('stays quiet about the past of a wallet that this phone has not shown yet', async () => {
  mockStorage.set('veil_notified_movements', JSON.stringify(['of-the-other-money']));
  mockLoadActivity.mockResolvedValue([{ ...received('b'), timestamp: 200 }, { ...received('a'), timestamp: 100 }]);
  await expect(checkForNewActivity()).resolves.toBe(0);

  mockLoadActivity.mockResolvedValue([{ ...received('c'), timestamp: 300 }, { ...received('b'), timestamp: 200 }]);
  await expect(checkForNewActivity()).resolves.toBe(1);
  expect(mockFire).toHaveBeenCalledWith({ type: 'received', eventId: 'op-c' });
});

it('goes on from the newest payment that was told about', async () => {
  mockStorage.set('veil_notified_movements', JSON.stringify(['told']));
  mockLoadActivity.mockResolvedValue([{ ...received('new'), timestamp: 300 }, { ...received('told'), timestamp: 200 }, { ...received('past'), timestamp: 100 }]);

  await expect(checkForNewActivity()).resolves.toBe(1);
  expect(mockFire).toHaveBeenCalledWith({ type: 'received', eventId: 'op-new' });
});

it('tells of a transaction once, although it holds several payments, and not again when it has other rows', async () => {
  shownBefore();
  // Kept by an earlier Veil, which wrote down each movement of a transaction.
  mockStorage.set('veil_notified_movements', JSON.stringify(['told|sent|GOTHER|152.2779|XLM']));
  const sent = { ...received('bulk'), type: 'sent' as const };
  mockLoadActivity.mockResolvedValue([{ ...received('told'), type: 'sent' }, { ...sent, id: 'op-second', counterparty: 'GOTHER' }, sent]);

  await expect(checkForNewActivity()).resolves.toBe(1);
  expect(mockFire.mock.calls).toEqual([[{ type: 'sent', eventId: 'op-bulk' }]]);
  expect(JSON.parse(mockStorage.get('veil_notified_movements')!)).toEqual(['told', 'bulk']);
});
