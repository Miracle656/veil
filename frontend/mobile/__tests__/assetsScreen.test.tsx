/** The coins of this wallet: what is free, which can be added, and taking one off. */
import { act, byId, byLabel, draw, press, SMALL, wordsOf } from '../components/kit/testing';

import CoinsScreen from '../app/assets';
import { enableTrustline, NonZeroBalanceError, removeTrustline } from '../lib/enableUsdc';
import { readSend } from '../services/send';
import { BLEND_TEST_USDC_ISSUER } from '../shared/lib/assets';

const USDC = { code: 'USDC', issuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5', name: null };
let mockHeld: object[] = [];
let mockNetwork = 'mainnet';
/** Whether the spending account is on Stellar. */
let mockOpen = true;
jest.mock('expo-router', () => ({ useRouter: () => ({ back: jest.fn(), push: jest.fn(), canGoBack: () => true }), useFocusEffect: (effect: () => void) => jest.requireActual('react').useEffect(effect, [effect]) }));
jest.mock('expo-status-bar', () => ({ StatusBar: 'StatusBar' }));
jest.mock('react-native-keyboard-controller', () => ({ KeyboardEvents: { addListener: () => ({ remove: () => undefined }) }, useReanimatedKeyboardAnimation: () => ({ height: { value: 0 }, progress: { value: 0 } }) }));
jest.mock('../hooks/useReduceMotion', () => ({ useReduceMotion: () => true }));
jest.mock('../hooks/useNetwork', () => ({ useNetwork: () => ({ networkName: mockNetwork }) }));
jest.mock('../lib/network', () => ({ ...jest.requireActual('../lib/network'), getNetworkName: () => mockNetwork }));
jest.mock('../lib/walletRepair', () => ({ ensureCorrectWalletAddress: async () => 'a wallet' }));
jest.mock('../lib/fetchPrice', () => ({ ...jest.requireActual('../lib/fetchPrice'), fetchPrice: async () => null }));
jest.mock('../lib/assets', () => ({
  ...jest.requireActual('../lib/assets'),
  fetchHeldAssets: async () => mockHeld,
  classicAccountExists: () => mockOpen,
  fetchIssuerFlags: async () => ({ auth_revocable: true }),
}));
jest.mock('../lib/enableUsdc', () => ({ ...jest.requireActual('../lib/enableUsdc'), enableTrustline: jest.fn(async () => 'hash'), removeTrustline: jest.fn(async () => ({ hash: 'hash', freedXlm: 0.5 })) }));
jest.mock('../services/send', () => ({ ...jest.requireActual('../services/send'), readSend: jest.fn() }));

/** What Send reads: the spending account, and what is in the wallet's contract. */
const holds = (coins: { code: string; issuer?: string; account?: bigint; spending?: bigint; wallet: bigint }[], walletRead = true) =>
  jest.mocked(readSend).mockResolvedValue({ walletRead, coins: coins.map((coin) => ({ issuer: coin.code === 'XLM' ? null : USDC.issuer, account: 0n, spending: 0n, ...coin })) } as never);
const settle = () => act(async () => new Promise((ok) => setTimeout(ok, 20)));
const show = async (phone?: typeof SMALL) => {
  const tree = draw(<CoinsScreen />, phone);
  await settle();
  return tree;
};
beforeEach(() => {
  mockHeld = [];
  mockNetwork = 'mainnet';
  mockOpen = true;
  holds([{ code: 'XLM', spending: 99_157_097_622n, wallet: 0n }]);
  jest.mocked(enableTrustline).mockClear();
  jest.mocked(removeTrustline).mockClear();
});

it('says what is free of the XLM, and nothing when it was not read', async () => {
  const tree = await show();
  expect(wordsOf(tree)).toContain('9,915.7097');
  expect(wordsOf(tree).join(' ')).not.toContain('in your wallet');
  act(() => tree.unmount());
  jest.mocked(readSend).mockRejectedValue(new Error('no answer'));
  const other = await show(SMALL);
  expect(wordsOf(other)).toContain('In your spending account');
  expect(wordsOf(other)).not.toContain('Free to use');
  expect(wordsOf(other)).toContain('What is in your wallet could not be read just now.');
  press(other, 'add-EURC');
  await settle();
  expect(wordsOf(other)).not.toContain('Free to use after that');
  act(() => other.unmount());
});

it('shows the coins of the spending account, and says how much more of each is in the wallet', async () => {
  mockNetwork = 'testnet';
  mockHeld = [{ ...USDC, balance: '1.2000000' }];
  holds([
    { code: 'XLM', account: 120_000_000n, spending: 94_900_000n, wallet: 200_000_000n },
    { code: 'USDC', account: 12_000_000n, spending: 12_000_000n, wallet: 20_000_000n },
    { code: 'EURC', account: 50_000_000n, spending: 50_000_000n, wallet: 0n },
  ]);
  const tree = await show(SMALL);
  const words = wordsOf(tree);
  expect(words.slice(words.indexOf('Free to use'))).toEqual(expect.arrayContaining(['9.49', 'XLM', '20 XLM more is in your wallet.', 'In your spending account', '1.2', '2 USDC more is in your wallet.']));
  // Two places, two sums.
  expect(words.join(' ')).not.toMatch(/29\.49|3\.2|EURC more/);
  press(tree, 'coin-USDC');
  await settle();
  expect(wordsOf(tree)).toContain('To take USDC off your spending account, send or swap all of it first.');
  act(() => tree.unmount());
});

it('offers a coin that only the wallet holds, and says how much of it is there', async () => {
  holds([{ code: 'XLM', account: 120_000_000n, spending: 94_900_000n, wallet: 0n }, { code: 'USDC', wallet: 20_000_000n }]);
  const tree = await show();
  const words = wordsOf(tree);
  expect(words).toContain('Only XLM so far.');
  expect(words.indexOf('2 USDC is in your wallet.')).toBeGreaterThan(words.indexOf('Only XLM so far.'));
  expect(words.indexOf('You can add')).toBeGreaterThan(words.indexOf('2 USDC is in your wallet.'));
  expect(byId(tree, 'add-USDC')).toBeDefined();
  act(() => tree.unmount());

  holds([{ code: 'XLM', spending: 94_900_000n, wallet: 0n }, { code: 'USDC', wallet: 0n }], false);
  const unread = await show();
  expect(wordsOf(unread)).toContain('What is in your wallet could not be read just now.');
  act(() => unread.unmount());
});

it('says that nothing is in a spending account that is not open yet', async () => {
  mockOpen = false;
  holds([{ code: 'XLM', wallet: 50_000_000n }]);
  const tree = await show();
  expect(wordsOf(tree)).toEqual(expect.arrayContaining(['5 XLM is in your wallet.', 'In your spending account', 'Nothing yet.', 'Bring some XLM into your spending account first. Then other coins can be added here.']));
  expect(wordsOf(tree)).not.toContain('Only XLM so far.');
  act(() => tree.unmount());
});

it('names each of the two test dollars that are in the wallet as its row does', async () => {
  mockNetwork = 'testnet';
  const blend = { ...USDC, issuer: BLEND_TEST_USDC_ISSUER };
  mockHeld = [{ ...USDC, balance: '1.0000000' }, { ...blend, balance: '2.0000000' }];
  holds([{ code: 'XLM', account: 120_000_000n, wallet: 0n }, { code: 'USDC', account: 10_000_000n, wallet: 30_000_000n }, { ...blend, account: 20_000_000n, wallet: 40_000_000n }]);
  const tree = await show();
  expect(wordsOf(tree)).toEqual(expect.arrayContaining(['USDC (Blend test)', '3 USDC more is in your wallet.', '4 USDC (Blend test) more is in your wallet.']));
  act(() => tree.unmount());
});

it('says who makes a coin, what it keeps aside and what its issuer can do, before it is added', async () => {
  const tree = await show();
  press(tree, 'add-EURC');
  await settle();
  const words = wordsOf(tree).join(' ');
  expect(words).toContain('Circle, circle.com');
  expect(words).toContain('0.5 XLM');
  expect(words).toContain('The issuer can freeze this balance');
  expect(enableTrustline).not.toHaveBeenCalled();
  press(tree, 'add-confirm');
  await settle();
  expect(enableTrustline).toHaveBeenCalledWith('EURC');
  expect(wordsOf(tree).join(' ')).toContain('Your spending account can hold EURC now.');
  act(() => tree.unmount());
});

it('takes a coin off only when nothing of it is left, and never one it does not know', async () => {
  mockNetwork = 'testnet';
  mockHeld = [{ ...USDC, balance: '12.5000000' }, { ...USDC, issuer: `G${'A'.repeat(55)}`, balance: '0.0000000' }];
  const tree = await show();
  expect(wordsOf(tree)).toContain('12.5');
  expect(wordsOf(tree).join('|')).toContain('Not verified by Veil, from GAAA');
  expect(byId(tree, 'coin-off')).toBeUndefined();
  press(tree, 'coin-USDC');
  await settle();
  expect(byId(tree, 'coin-off')).toBeUndefined();
  act(() => tree.unmount());

  mockHeld = [{ ...USDC, balance: '0.0000000' }];
  const empty = await show();
  press(empty, 'coin-USDC');
  await settle();
  expect(byLabel(empty, 'Kept aside for it: 0.5 XLM')).toBeDefined();
  expect(wordsOf(empty)).toContain('Take it off, 0.5 XLM comes back');
  jest.mocked(removeTrustline).mockRejectedValueOnce(new NonZeroBalanceError('1.0000000', 'USDC'));
  press(empty, 'coin-off');
  await settle();
  expect(wordsOf(empty).join(' ')).toContain('There is still 1 USDC here. Send or swap it first.');
  press(empty, 'coin-off');
  await settle();
  expect(wordsOf(empty).join(' ')).toContain('USDC is off your spending account, and 0.5 XLM is yours to use again.');
  act(() => empty.unmount());
});

it('says before a coin is taken off, and after, that what an empty pool of it keeps aside comes back too', async () => {
  mockNetwork = 'testnet';
  mockHeld = [{ ...USDC, balance: '0.0000000', emptyPools: 1 }];
  const tree = await show();
  press(tree, 'coin-USDC');
  await settle();
  expect(byLabel(tree, 'Kept aside for it: 1.5 XLM')).toBeDefined();
  expect(wordsOf(tree)).toContain('Take it off, 1.5 XLM comes back');
  jest.mocked(removeTrustline).mockResolvedValueOnce({ hash: 'hash', freedXlm: 1.5 });
  press(tree, 'coin-off');
  await settle();
  expect(wordsOf(tree).join(' ')).toContain('USDC is off your spending account, and 1.5 XLM is yours to use again.');
  act(() => tree.unmount());
});
