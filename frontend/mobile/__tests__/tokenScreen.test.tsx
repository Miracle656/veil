/** The page of one coin. */
import { act, byId, draw, press, SMALL, wordsOf } from '../components/kit/testing';

import { Keypair } from '@stellar/stellar-sdk';

const mockIssuer = Keypair.random().publicKey();
let mockId = 'XLM';
let mockNetwork = 'testnet';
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
jest.mock('../services/OnNetwork', () => ({ OnNetwork: ({ children }: { children: (n: string) => unknown }) => children(mockNetwork) }));
jest.mock('../lib/walletStore', () => ({ getWalletAddress: async () => mockIssuer }));
/** The newest payments, or what Stellar answers instead. */
const mockFeed = jest.fn();
/** Whether some of the wallet's own payments could not be read. */
let mockPartly = false;
jest.mock('../lib/horizonActivity', () => ({
  loadHorizonActivityPage: async (_wallet: string, _limit: number, _cursor: undefined, { loud }: { loud?: boolean } = {}) => ({
    partly: mockPartly,
    // Whoever does not ask to hear of it gets nothing instead.
    records: await mockFeed().catch((error: Error) => {
      if (loud) throw error;
      return [];
    }),
  }),
}));
jest.mock('../lib/assets', () => ({ ...jest.requireActual('../lib/assets'), fetchIssuerFlags: async () => ({ auth_revocable: true, auth_clawback_enabled: true }) }));
const mockRead = jest.fn();
jest.mock('../services/send', () => ({ ...jest.requireActual('../services/send'), readSend: () => mockRead() }));

import TokenRoute from '../app/token/[id]';
import { NO_ANSWER } from '../services/say';

const units = (n: number) => BigInt(Math.round(n * 1e7));
const now = (...coins: object[]) => ({ network: 'testnet', account: mockIssuer, wallet: null, walletShut: null, walletRead: true, fee: 100n, callRoom: 0n, lines: [], coins });
const drawn: ReturnType<typeof draw>[] = [];
const open = async (phone?: typeof SMALL) => {
  const tree = draw(<TokenRoute />, phone);
  drawn.push(tree);
  for (let i = 0; i < 5; i++) await act(async () => new Promise((ok) => setTimeout(ok, 5)));
  return tree;
};
beforeEach(() => {
  mockId = 'XLM';
  mockNetwork = 'testnet';
  mockPartly = false;
  mockPush.mockClear();
  mockFeed.mockResolvedValue([]);
  mockRead.mockResolvedValue({ ...now({ code: 'XLM', issuer: null, name: '', account: units(10), spending: units(8.5) - 100n, wallet: units(30), usd: 0.12 }), lines: [`USDC:${mockIssuer}`] });
});
afterEach(() => act(() => drawn.splice(0).forEach((tree) => tree.unmount())));

it.each([undefined, SMALL])('says how much there is in all, where it is, and what Stellar keeps', async (phone) => {
  const tree = await open(phone);
  expect(wordsOf(tree)).toEqual(expect.arrayContaining(['XLM', '40', 'Test money. 1 XLM is $0.12', '30 XLM', '10 XLM', '1.5 XLM', 'Stellar holds 1 XLM to keep your account open, and 0.5 for each other coin in it. It is yours, and it cannot be sent.', 'Nothing lately in XLM.']));
  press(tree, 'token-send');
  expect(mockPush).toHaveBeenCalledWith({ pathname: '/send', params: { asset: 'XLM' } });
});
const [NOTE, OPEN] = ['1 for the note that lets your passkey find this wallet on a new phone', 'Stellar holds 1 XLM to keep your account open'];
it.each([
  ['nothing else', 1, 0, null, `${OPEN}.`],
  ['the notes of a passkey', 2, 0, 'C1', `${OPEN}, and ${NOTE}.`],
  ['two coins and the notes', 3, 2, 'C1', `${OPEN}, 0.5 for each other coin in it, and ${NOTE}.`],
  ['more than that', 4.5, 2, 'C1', `${OPEN}, 0.5 for each other coin in it, 1 for each pool you are in, ${NOTE}, up to 2 for each money link that waits, and what your open offers hold.`],
  ['an offer, without a passkey', 21.5, 0, null, `${OPEN}, up to 2 for each money link that waits, and what your open offers hold.`],
  ['an offer of very little', 2.3, 0, 'C1', `${OPEN}, ${NOTE}, up to 2 for each money link that waits, and what your open offers hold.`],
  ['an offer of very little, before the notes are there', 1.3, 0, 'C1', `${OPEN}, up to 2 for each money link that waits, and what your open offers hold.`],
])('says what Stellar keeps XLM for, without the fee: %s', async (_, kept, coins, wallet, words) => {
  const held = { code: 'XLM', issuer: null, name: '', account: units(50), wallet: 0n, usd: 0.12 };
  mockRead.mockResolvedValue({ ...now({ ...held, spending: units(50 - kept) - 100n }), wallet, lines: Array(coins).fill('USDC') });
  expect(wordsOf(await open())).toEqual(expect.arrayContaining(['Kept by Stellar', `${kept} XLM`, `${words} It is yours, and it cannot be sent.`]));
});
it('finds no reason for what is less than one fee, when nothing can be sent', async () => {
  mockRead.mockResolvedValue({ ...now({ code: 'XLM', issuer: null, name: '', account: units(1) + 99n, spending: 0n, wallet: 0n, usd: 0.12 }), wallet: 'C1' });
  expect(wordsOf(await open())).toEqual(expect.arrayContaining(['Kept by Stellar', '1 XLM', `${OPEN}. It is yours, and it cannot be sent.`]));
});
it('says that Stellar did not answer, and not that there was nothing', async () => {
  mockFeed.mockRejectedValueOnce(Object.assign(new Error('Request failed with status code 504'), { response: { status: 504 } }));
  const tree = await open();
  expect(wordsOf(tree)).not.toContain('Nothing lately in XLM.');
  expect(wordsOf(tree)).toContain(NO_ANSWER);
  press(tree, 'Try again');
  await act(async () => new Promise((ok) => setTimeout(ok, 5)));
  expect(wordsOf(tree)).toContain('Nothing lately in XLM.');
});
it('says so when only some of the payments were read and none of them is in this coin', async () => {
  mockPartly = true;
  const tree = await open();
  expect(wordsOf(tree)).not.toContain('Nothing lately in XLM.');
  expect(wordsOf(tree)).toContain(NO_ANSWER);
  mockFeed.mockResolvedValue([{ id: 'a', type: 'received', counterparty: 'abc', timestamp: 1, amount: '4', asset: 'XLM', coin: 'native' }]);
  press(tree, 'Try again');
  await act(async () => new Promise((ok) => setTimeout(ok, 5)));
  expect(wordsOf(tree)).toContain('+4');
  expect(wordsOf(tree)).not.toContain(NO_ANSWER);
});
const USDC = `USDC:${mockIssuer}`;
it('shows what came and went in this coin, whichever half of a swap or a pool it was', async () => {
  const at = { counterparty: 'abc', timestamp: 1 };
  mockFeed.mockResolvedValue([
    { ...at, id: 'a', type: 'sent', pool: 'in', amount: '1', asset: 'XLM', coin: 'native', destAmount: '1.97', destAsset: 'USDC', destCoin: USDC },
    { ...at, id: 'b', type: 'swapped', amount: '7', asset: 'USDC', coin: USDC, destAmount: '3', destAsset: 'XLM', destCoin: 'native' },
    { ...at, id: 'c', type: 'sent', amount: '9', asset: 'USDC', coin: USDC },
  ]);
  const words = wordsOf(await open());
  expect(words).toEqual(expect.arrayContaining(['−1', '+3']));
  expect(words).not.toEqual(expect.arrayContaining(['−1.97']));
  expect(words).not.toEqual(expect.arrayContaining(['−9.00']));
});
it('leaves out a coin that has only the name of this one', async () => {
  mockId = USDC;
  const at = { counterparty: 'abc', timestamp: 1, type: 'received' };
  mockFeed.mockResolvedValue([
    { ...at, id: 'a', amount: '4', asset: 'USDC', coin: USDC },
    { ...at, id: 'b', amount: '1,000', asset: 'USDC', coin: `USDC:${Keypair.random().publicKey()}`, unknown: true },
  ]);
  const words = wordsOf(await open());
  expect(words).toContain('+4.00');
  expect(words).not.toContain('+1,000');
  expect(words).not.toContain('+1,000.00');
});
it('shows nothing of XLM on the page of a code that nobody issues', async () => {
  mockId = 'usdy';
  mockFeed.mockResolvedValue([{ id: 'a', type: 'received', counterparty: 'abc', timestamp: 1, amount: '4', asset: 'XLM', coin: 'native' }]);
  const words = wordsOf(await open());
  expect(words).toContain('Nothing lately in usdy.');
  expect(words).not.toContain('+4');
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
it('says with real money why a coin that Veil does not know has no price', async () => {
  mockId = `USDC:${mockIssuer}`;
  mockNetwork = 'mainnet';
  mockRead.mockResolvedValue(now({ code: 'USDC', issuer: mockIssuer, name: 'USDC', account: units(3), spending: units(3), wallet: 0n, usd: null }));
  const words = wordsOf(await open()).join(' ');
  expect(words).toContain('No price, because Veil does not know this coin');
  expect(words).not.toContain('just now');
});
it('says that the wallet was not read, beside what the spending account has', async () => {
  const coin = { code: 'XLM', issuer: null, name: '', account: units(10), spending: units(9), wallet: 0n, usd: 0.12 };
  mockRead.mockResolvedValue({ ...now(coin), wallet: 'C1', walletRead: false });
  expect(wordsOf(await open())).toEqual(expect.arrayContaining(['10', 'What is in your wallet could not be read just now.']));
  mockRead.mockResolvedValue({ ...now(coin), wallet: 'C1' });
  expect(wordsOf(await open())).not.toContain('What is in your wallet could not be read just now.');
});
it('a balance that was not read is not shown as nothing', async () => {
  mockRead.mockRejectedValue(new Error('Network request failed'));
  const tree = await open();
  expect(byId(tree, 'token-trouble')).toBeDefined();
  expect(byId(tree, 'token-figure')).toBeUndefined();
});
