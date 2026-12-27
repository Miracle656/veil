/** What is told as a new payment, and what is a wallet's past. */
import AsyncStorage from '@react-native-async-storage/async-storage';

import { act, draw } from '../../components/kit/testing';
import { useActivityRows } from '../../components/home/useHome';
import { hydrateActivityFeed, movementKey, type TxRecord } from '../../lib/activityFeed';
import type { VeilNetworkName } from '../../lib/network';
import { __resetNotifiedMovementsForTest, countAsTold } from '../../lib/notifiedMovements';
import { VEIL_FEE_ACCOUNT } from '../../lib/platformFee';
import { CCTP_STELLAR } from '../../shared/lib/cctp';
import { PERPS_MARKETS } from '../../shared/lib/perpsMarkets';
import { BLEND_FIXED_V2, BLEND_FIXED_V21 } from '../../shared/lib/yield/mainnet';
import { BLEND_LENDING_POOLS_TESTNET, DEFINDEX_USDC_VAULT_TESTNET } from '../../shared/lib/yield/testnet';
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

it('does not tell again of a transaction that was told on this phone, when it has other rows now', async () => {
  await AsyncStorage.setItem('veil_notified_movements', JSON.stringify([paid('b', 200), { ...paid('a', 100), type: 'sent' as const, amount: '152.2779' }].map(movementKey)));
  await AsyncStorage.setItem('veil_notified_since', JSON.stringify({ [`mainnet|C${wallet + 1}`]: 50 }));
  await open();
  await read(paid('b', 200), { ...paid('a', 100, 'sent'), amount: '5' });
  expect(told()).toEqual([]);
});

describe('a transaction', () => {
  /** What is told of one that comes in after the first page, with the rows that it has at each look. */
  const toldOf = async (...looks: Partial<TxRecord>[][]) => {
    await open();
    await read(paid('first', 100));
    for (const rows of looks) await read(...rows.map((row) => ({ ...paid('', 200), hash: 'one', ...row })), paid('first', 100));
    return told();
  };

  it('is told once, although it holds several payments', async () => {
    expect(await toldOf([{ id: '1', type: 'sent' }, { id: '2', type: 'sent', counterparty: 'G2' }])).toEqual(['1']);
  });

  it('is not told again when another source has other rows for it', async () => {
    const events: Partial<TxRecord>[] = [{ id: '123-0', type: 'sent', amount: '152.2779' }];
    const horizon: Partial<TxRecord>[] = [{ id: '124', type: 'swapped', amount: '152,277.853' }, { id: '126', type: 'sent', amount: '4' }];
    expect(await toldOf(events, horizon, events)).toEqual(['123-0']);
  });

  it.each([[[]], [['paid']]])('is told by the payment in it, and not by the swap, the pool, the dust or Veil’s fee beside it: %s', async (paid) => {
    const beside: Partial<TxRecord>[] = [{ id: '1', type: 'swapped' }, { id: '2', type: 'sent', pool: 'in' }, { id: '3', amount: '0', isDust: true }, { id: '4', type: 'sent', counterparty: VEIL_FEE_ACCOUNT }];
    expect(await toldOf([...beside, ...paid.map((id) => ({ id }))])).toEqual(paid);
  });

  it('is no payment when money left and money came: the person exchanged it', async () => {
    expect(await toldOf([{ id: 'w-1', type: 'sent', amount: '18' }, { id: 'w-2', amount: '2.0986', asset: 'USDC' }])).toEqual([]);
    // Also when Veil does not know what came.
    expect(await toldOf([{ id: 'w-1', hash: 'two', type: 'sent', amount: '18' }, { id: 'w-2', hash: 'two', amount: '2.0986', asset: 'KALE', unknown: true }])).toEqual([]);
  });

  it('is told by the money that came, and not by a coin that Veil does not know', async () => {
    const strange: Partial<TxRecord> = { id: '1', amount: '1,000', asset: 'KALE', unknown: true };
    expect(await toldOf([strange])).toEqual([]);
    expect(await toldOf([{ ...strange, hash: 'two' }, { id: '2', hash: 'two' }])).toEqual(['2']);
  });

  it('is told when the person sent a coin that Veil does not know', async () => {
    expect(await toldOf([{ id: '1', type: 'sent', asset: 'KALE', unknown: true }])).toEqual(['1']);
  });

  it.each([
    ...[...BLEND_LENDING_POOLS_TESTNET, DEFINDEX_USDC_VAULT_TESTNET, BLEND_FIXED_V2, BLEND_FIXED_V21].map(({ id, name }) => [name, id]),
    ...PERPS_MARKETS.map(({ code, contract }) => [code, contract]),
  ])('is not told when it brought the person’s own money out of a tool of Veil: %s', async (_, counterparty) => {
    expect(await toldOf([{ id: '1', counterparty }])).toEqual([]);
    expect(await toldOf([{ id: '2', hash: 'two', counterparty, type: 'sent' }])).toEqual(['2']);
  });

  it('is told when it brought money from another chain', async () => {
    expect(await toldOf([{ id: '1', counterparty: CCTP_STELLAR.mainnet.forwarder }])).toEqual(['1']);
  });

  it('is not told when it is one of the app’s own', async () => {
    await countAsTold('one');
    expect(await toldOf([{ id: '1' }])).toEqual([]);
  });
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
