/** Home when the network says nothing, and when the money that is chosen has no wallet. */
import { act, draw } from '../../kit/testing';

import { hydrateActivityFeed, subscribeActivityFeed, type TxRecord } from '../../../lib/activityFeed';
import { NO_ANSWER } from '../../../services/say';
import { PATIENCE_MS, SLOW_MS } from '../patience';
import { useHome } from '../useHome';

const mockRead = jest.fn();
const mockReplace = jest.fn();
let mockNetwork = 'testnet';
let mockWallet: Record<string, string | null> = {};
const mockThere = jest.fn(async () => 'none');
jest.mock('expo-router', () => {
  const router = { replace: (to: string) => mockReplace(to) };
  return { useRouter: () => router, useFocusEffect: (effect: () => void) => jest.requireActual('react').useEffect(() => effect(), [effect]) };
});
jest.mock('../../../services/home', () => ({ ...jest.requireActual('../../../services/home'), readHome: () => mockRead(), readPrices: async () => ({ XLM: 0.12 }) }));
jest.mock('../../../hooks/useNetwork', () => ({ useNetwork: () => ({ networkName: mockNetwork }) }));
jest.mock('../../../hooks/usePolling', () => ({ usePolling: () => undefined }));
jest.mock('../../../hooks/useCurrency', () => ({ useCurrency: () => ({ format: String }) }));
const mockPage = jest.fn();
jest.mock('../../../lib/horizonActivity', () => ({ loadHorizonActivityPage: (...asked: unknown[]) => mockPage(...asked) }));
jest.mock('../../../lib/whichWallet', () => ({ toTheWalletThereIs: () => mockThere() }));
jest.mock('../../../lib/walletRepair', () => ({ ensureCorrectWalletAddress: async () => mockWallet[mockNetwork] ?? null }));
jest.mock('../../../lib/walletBreadcrumbs', () => ({ ensureBreadcrumbs: async () => undefined }));
jest.mock('../../../lib/passkeyLogin', () => ({ recoverStoredWalletFeePayer: async () => ({ swept: false }) }));

let home: ReturnType<typeof useHome>;
function Look() {
  home = useHome();
  return null;
}
const pass = (ms: number) => act(async () => jest.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  jest.useFakeTimers();
  mockNetwork = 'testnet';
  mockWallet = { testnet: 'C1' };
  mockReplace.mockClear();
  mockPage.mockReset().mockReturnValue(new Promise(() => undefined));
});
afterEach(() => jest.useRealTimers());

it('says that it is slow, then that nothing came, and takes an answer that comes later', async () => {
  let answer: (now: unknown) => void = () => undefined;
  mockRead.mockReturnValue(new Promise((ok) => (answer = ok)));
  const tree = draw(<Look />);
  await pass(10);
  await pass(SLOW_MS - 1000);
  expect([home.slow, home.trouble]).toEqual([false, null]);
  await pass(2000);
  expect([home.slow, home.trouble]).toEqual([true, null]);
  await pass(PATIENCE_MS);
  expect([home.slow, home.trouble, home.activity.trouble]).toEqual([false, NO_ANSWER, NO_ANSWER]);
  // Pressed: it is seen to ask again.
  await act(async () => void home.again());
  expect(home.trouble).toBeNull();
  expect(home.pooled).toEqual({});
  await act(async () => answer({ network: 'testnet', address: 'C1', held: [{ code: 'XLM', issuer: null, units: 99_850_000_000n }], pooled: { S: 5n } }));
  // What is in a pool has a row of its own and is not in the sum.
  expect([home.total?.text, home.trouble, home.pooled]).toEqual(['9,985', null, { S: 5n }]);
  act(() => tree.unmount());
});

it('shows no payment of the other money, also when this one has no wallet', async () => {
  mockRead.mockReturnValue(new Promise(() => undefined));
  const tree = draw(<Look />);
  await pass(10);
  await act(async () => hydrateActivityFeed([{ id: '1' } as TxRecord]));
  expect(home.activity.rows).toHaveLength(1);
  mockNetwork = 'mainnet';
  mockThere.mockResolvedValue('back');
  act(() => tree.update(<Look key="same" />));
  await pass(10);
  expect(home.activity.rows).toEqual([]);
  expect(mockReplace).not.toHaveBeenCalled();
  act(() => tree.unmount());
});

it('leads to Welcome when there is no wallet for either money', async () => {
  mockWallet = {};
  mockThere.mockResolvedValue('none');
  const tree = draw(<Look />);
  await pass(10);
  expect(mockReplace).toHaveBeenCalledWith('/welcome');
  act(() => tree.unmount());
});

describe('payments, while the events of the wallet are still read', () => {
  const paid = (id: string) => ({ id, type: 'received', amount: '5', asset: 'XLM', counterparty: 'G1', timestamp: 1, hash: `h${id}` }) as TxRecord;
  type Asked = { onPayments: (records: TxRecord[]) => void };
  let asked: Asked;
  let whole: (page: { records: TxRecord[] }) => void;
  beforeEach(() => {
    hydrateActivityFeed([]);
    mockRead.mockReturnValue(new Promise(() => undefined));
    mockPage.mockImplementation((...[, , , how]: [string, number, undefined, Asked]) => {
      asked = how;
      return new Promise((ok) => (whole = ok));
    });
  });

  it('shows those of the spending account at once, and hands the feed only the whole page', async () => {
    const fed: string[][] = [];
    const stop = subscribeActivityFeed((records) => fed.push(records.map(({ id }) => id)));
    const tree = draw(<Look />);
    await pass(10);
    await act(async () => asked.onPayments([paid('1')]));
    expect([home.activity.rows.map(({ id }) => id), home.activity.settled]).toEqual([['1'], true]);
    await pass(PATIENCE_MS * 2);
    expect(home.activity.trouble).toBeNull();
    expect(fed.flat()).toEqual([]);
    await act(async () => whole({ records: [paid('2'), paid('1')] }));
    expect(home.activity.rows.map(({ id }) => id)).toEqual(['2', '1']);
    expect(fed.filter((ids) => ids.length)).toEqual([['2', '1']]);
    stop();
    act(() => tree.unmount());
  });

  it('has patience again after an answer without payments, and does not say yet that there are none', async () => {
    const tree = draw(<Look />);
    await pass(10);
    await pass(PATIENCE_MS - 1000);
    await act(async () => asked.onPayments([]));
    await pass(PATIENCE_MS - 1000);
    expect([home.activity.settled, home.activity.trouble]).toEqual([false, null]);
    await act(async () => whole({ records: [] }));
    expect([home.activity.settled, home.activity.trouble]).toEqual([true, null]);
    act(() => tree.unmount());
  });
});
