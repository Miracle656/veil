/** The page of one coin. */
import { act, byId, draw, press, SMALL, wordsOf } from '../components/kit/testing';

import { Keypair } from '@stellar/stellar-sdk';

const mockIssuer = Keypair.random().publicKey();
let mockId = 'XLM';
const mockPush = jest.fn();
jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual('react');
  const router = { push: (to: unknown) => mockPush(to), back: jest.fn(), canGoBack: () => true };
  return { useRouter: () => router, useFocusEffect: (f: () => void) => useEffect(f, [f]), useLocalSearchParams: () => ({ id: mockId }) };
});
jest.mock('expo-haptics', () => ({ selectionAsync: jest.fn(async () => undefined) }));
jest.mock('expo-status-bar', () => ({ StatusBar: 'StatusBar' }));
jest.mock('react-native-keyboard-controller', () => ({ KeyboardEvents: { addListener: () => ({ remove: () => undefined }) }, useReanimatedKeyboardAnimation: () => ({ height: { value: 0 }, progress: { value: 0 } }) }));
jest.mock('../hooks/useReduceMotion', () => ({ useReduceMotion: () => true }));
jest.mock('../hooks/useNetwork', () => ({ useNetwork: () => ({ networkName: 'testnet' }) }));
jest.mock('../hooks/useTheme', () => ({ useTheme: () => ({ isDark: true }) }));
jest.mock('../hooks/useReverseName', () => ({ useReverseName: () => ({ name: null }) }));
jest.mock('../hooks/useCurrency', () => ({ useCurrency: () => ({ format: (usd: number) => `$${usd.toFixed(2)}` }) }));
jest.mock('../hooks/useHiddenAmounts', () => ({ useHiddenAmounts: () => ({ hidden: false, mask: (s: string) => s }) }));
jest.mock('../components/activity/useNames', () => {
  const { NO_NAMES } = jest.requireActual('../lib/activityWords');
  return { useNames: () => NO_NAMES };
});
jest.mock('../services/OnNetwork', () => ({ OnNetwork: ({ children }: { children: (n: string) => unknown }) => children('testnet') }));
jest.mock('../lib/walletStore', () => ({ getWalletAddress: async () => mockIssuer }));
const mockFeed = jest.fn();
jest.mock('../lib/horizonActivity', () => ({ loadHorizonActivity: () => mockFeed() }));
jest.mock('../lib/assets', () => ({ ...jest.requireActual('../lib/assets'), fetchIssuerFlags: async () => ({ auth_revocable: true, auth_clawback_enabled: true }) }));
const mockRead = jest.fn();
jest.mock('../services/send', () => ({ ...jest.requireActual('../services/send'), readSend: () => mockRead() }));

import TokenRoute from '../app/token/[id]';

const units = (n: number) => BigInt(Math.round(n * 1e7));
const now = (...coins: object[]) => ({ network: 'testnet', account: mockIssuer, wallet: null, walletShut: null, walletRead: true, fee: 100n, callRoom: 0n, coins });
const drawn: ReturnType<typeof draw>[] = [];
const open = async (phone?: typeof SMALL) => {
  const tree = draw(<TokenRoute />, phone);
  drawn.push(tree);
  for (let i = 0; i < 5; i++) await act(async () => new Promise((ok) => setTimeout(ok, 5)));
  return tree;
};
beforeEach(() => {
  mockId = 'XLM';
  mockPush.mockClear();
  mockFeed.mockResolvedValue([]);
  mockRead.mockResolvedValue(now({ code: 'XLM', issuer: null, name: '', account: units(10), spending: units(8.5), wallet: units(30), usd: 0.12 }));
});
afterEach(() => act(() => drawn.splice(0).forEach((tree) => tree.unmount())));

it.each([undefined, SMALL])('says how much there is in all, where it is, and what Stellar keeps', async (phone) => {
  const tree = await open(phone);
  expect(wordsOf(tree)).toEqual(expect.arrayContaining(['XLM', '40', 'Test money. 1 XLM is $0.12', '30 XLM', '10 XLM', '1.5 XLM', 'Stellar holds 1 XLM to keep an account open, 0.5 more for each other coin it holds, and 1 more for each pool you are in. It is yours, and it cannot be sent.', 'Nothing has come or gone in XLM yet.']));
  press(tree, 'token-send');
  expect(mockPush).toHaveBeenCalledWith({ pathname: '/send', params: { asset: 'XLM' } });
});
it('shows what came and went in this coin, whichever half of a swap or a pool it was', async () => {
  const at = { counterparty: 'abc', timestamp: 1 };
  mockFeed.mockResolvedValue([
    { ...at, id: 'a', type: 'sent', pool: 'in', amount: '1', asset: 'XLM', destAmount: '1.97', destAsset: 'USDC' },
    { ...at, id: 'b', type: 'swapped', amount: '7', asset: 'USDC', destAmount: '3', destAsset: 'XLM' },
    { ...at, id: 'c', type: 'sent', amount: '9', asset: 'USDC' },
  ]);
  const words = wordsOf(await open());
  expect(words).toEqual(expect.arrayContaining(['−1', '+3']));
  expect(words).not.toEqual(expect.arrayContaining(['−1.97']));
  expect(words).not.toEqual(expect.arrayContaining(['−9.00']));
});
it('names who issues a coin, what they can do, and warns of one it does not know', async () => {
  mockId = `USDC:${mockIssuer}`;
  mockRead.mockResolvedValue(now({ code: 'USDC', issuer: mockIssuer, name: 'USDC', account: units(3), spending: units(3), wallet: 0n, usd: null }));
  const tree = await open();
  const words = wordsOf(tree).join(' ');
  // Test money is worth nothing, so nothing is said of a price.
  expect(words).toContain('Test money, no value');
  expect(words).not.toContain('≈');
  expect(words).toContain('Veil does not know who issues this coin.');
  expect(words).toContain('The issuer can freeze this balance or take it back');
  expect(byId(tree, 'token-swap')).toBeUndefined();
  press(tree, 'token-send');
  expect(mockPush).toHaveBeenCalledWith({ pathname: '/send', params: { asset: 'USDC', issuer: mockIssuer } });
});
it('a balance that was not read is not shown as nothing', async () => {
  mockRead.mockRejectedValue(new Error('Network request failed'));
  const tree = await open();
  expect(byId(tree, 'token-trouble')).toBeDefined();
  expect(byId(tree, 'token-figure')).toBeUndefined();
});
