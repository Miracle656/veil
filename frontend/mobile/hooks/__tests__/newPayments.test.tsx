/** What is told as a new payment, and what is a wallet's past. */
import AsyncStorage from '@react-native-async-storage/async-storage';

import { act, draw } from '../../components/kit/testing';
import { useActivityRows } from '../../components/home/useHome';
import { hydrateActivityFeed, movementKey, type TxRecord } from '../../lib/activityFeed';
import type { VeilNetworkName } from '../../lib/network';
import { __resetNotifiedMovementsForTest } from '../../lib/notifiedMovements';
import { useNotifications } from '../useNotifications';

const mockTold = jest.fn(async (_: { eventId: string }) => undefined);
const mockPage = jest.fn();
jest.mock('expo-notifications', () => ({
  getLastNotificationResponseAsync: async () => null,
  addNotificationResponseReceivedListener: () => ({ remove: () => undefined }),
}));
jest.mock('expo-router', () => ({ useRouter: () => ({ push: () => undefined }), useSegments: () => ['dashboard'], useFocusEffect: () => undefined }));
jest.mock('../../lib/notifications', () => ({ fireTransferNotification: (what: { eventId: string }) => mockTold(what), routeForNotificationResponse: () => null }));
jest.mock('../../lib/horizonActivity', () => ({ loadHorizonActivityPage: () => mockPage() }));
jest.mock('../../lib/whatsNew', () => ({ noteBusy: () => undefined }));

const paid = (id: string, timestamp: number, type: TxRecord['type'] = 'received'): TxRecord => ({ id, type, amount: '5', asset: 'XLM', counterparty: 'G1', timestamp, hash: `h${id}` });

let feed: ReturnType<typeof useActivityRows>;
function App({ address, money }: { address: string; money: VeilNetworkName }) {
  useNotifications();
  feed = useActivityRows(address, money);
  return null;
}
const settle = () => act(async () => void (await new Promise((ok) => setTimeout(ok, 0))));
const read = async (...records: TxRecord[]) => {
  mockPage.mockResolvedValue({ records });
  await act(async () => feed.read());
};
const told = () => mockTold.mock.calls.map(([{ eventId }]) => eventId);
let wallet = 0;
let tree: ReturnType<typeof draw>;
const open = async (money: VeilNetworkName = 'mainnet', address = `C${++wallet}`) => {
  const screen = <App address={address} money={money} />;
  if (tree) act(() => tree.update(screen));
  else tree = draw(screen);
  await settle();
};
const DAY = 86_400;

beforeEach(async () => {
  if (tree) act(() => tree.unmount());
  tree = undefined as never;
  mockTold.mockClear();
  await AsyncStorage.clear();
  __resetNotifiedMovementsForTest();
  hydrateActivityFeed([]);
});

it('tells of what comes in after the first page, and of nothing that was on it', async () => {
  await open();
  await read(paid('b', 200), paid('a', 100));
  expect(told()).toEqual([]);
  await read(paid('c', 300), paid('b', 200), paid('a', 100));
  expect(told()).toEqual(['c']);
});

it('tells of nothing when the other money is shown for the first time, and then of what comes in there', async () => {
  await open('mainnet');
  await read(paid('a', 100));
  await open('testnet');
  await read(paid('t2', 900), paid('t1', 50));
  expect(told()).toEqual([]);
  await read(paid('t3', 950), paid('t2', 900), paid('t1', 50));
  expect(told()).toEqual(['t3']);
});

it('tells of what came in for the first money while the other was shown', async () => {
  const [first, second] = ['C-first', 'C-second'];
  await open('mainnet', first);
  await read(paid('a', 100));
  await open('testnet', second);
  await read(paid('t', 900));
  await open('mainnet', first);
  await read(paid('b', 200), paid('a', 100));
  expect(told()).toEqual(['b']);
});

it('tells of nothing when an older page is read', async () => {
  await open();
  await read(paid('b', 200));
  await act(async () => hydrateActivityFeed([paid('a', 100)], { merge: true }));
  expect(told()).toEqual([]);
});

it('says nothing of the payments an indexer brings before the first whole page', async () => {
  await open();
  await act(async () => hydrateActivityFeed([paid('a', 100)], { merge: true }));
  await read(paid('b', 200), paid('a', 100));
  expect(told()).toEqual([]);
});

it('tells of the first payment of a wallet that had none', async () => {
  await open();
  await read();
  await read(paid('a', Math.floor(Date.now() / 1000)));
  expect(told()).toEqual(['a']);
});

it('goes on from what was told on this phone: a payment since then is told, a row beside an older one is not', async () => {
  await AsyncStorage.setItem('veil_notified_movements', JSON.stringify([paid('b', 200), paid('a', 100)].map(movementKey)));
  await open();
  await read(paid('c', 300), paid('b', 200), { ...paid('b2', 200), hash: 'hb', amount: '7' }, paid('a', 100), { ...paid('a2', 100), hash: 'ha', amount: '7' });
  expect(told()).toEqual(['c']);
});

it('lets the line follow a day behind what was told', async () => {
  await open();
  await read(paid('a', 100));
  await read(paid('b', 5 * DAY), paid('a', 100));
  await read(paid('b', 5 * DAY), paid('a', 100));
  mockTold.mockClear();
  await act(async () => hydrateActivityFeed([paid('old', 3 * DAY)], { merge: true }));
  expect(told()).toEqual([]);
});
