/** The coins of this wallet: what is free, which can be added, and taking one off. */
import { act, byId, byLabel, draw, press, SMALL, wordsOf } from '../components/kit/testing';

import CoinsScreen from '../app/assets';
import { enableTrustline, NonZeroBalanceError, removeTrustline } from '../lib/enableUsdc';
import { readSend } from '../services/send';

const USDC = { code: 'USDC', issuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5', name: null };
let mockHeld: object[] = [];
let mockNetwork = 'mainnet';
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
  classicAccountExists: () => true,
  fetchIssuerFlags: async () => ({ auth_revocable: true }),
}));
jest.mock('../lib/enableUsdc', () => ({ ...jest.requireActual('../lib/enableUsdc'), enableTrustline: jest.fn(async () => 'hash'), removeTrustline: jest.fn(async () => ({ hash: 'hash', freedXlm: 0.5 })) }));
jest.mock('../services/send', () => ({ ...jest.requireActual('../services/send'), readSend: jest.fn() }));

const settle = () => act(async () => new Promise((ok) => setTimeout(ok, 20)));
const show = async (phone?: typeof SMALL) => {
  const tree = draw(<CoinsScreen />, phone);
  await settle();
  return tree;
};
beforeEach(() => {
  mockHeld = [];
  mockNetwork = 'mainnet';
  jest.mocked(readSend).mockResolvedValue({ coins: [{ code: 'XLM', issuer: null, spending: 99_157_097_622n }] } as never);
  jest.mocked(enableTrustline).mockClear();
  jest.mocked(removeTrustline).mockClear();
});

it('says what is free of the XLM, and nothing when it was not read', async () => {
  const tree = await show();
  expect(wordsOf(tree)).toContain('9,915.7097');
  act(() => tree.unmount());
  jest.mocked(readSend).mockRejectedValue(new Error('no answer'));
  const other = await show(SMALL);
  expect(wordsOf(other)).toContain('In this wallet');
  expect(wordsOf(other)).not.toContain('Free to use');
  press(other, 'add-EURC');
  await settle();
  expect(wordsOf(other)).not.toContain('Free to use after that');
  act(() => other.unmount());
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
  expect(wordsOf(tree).join(' ')).toContain('This wallet can hold EURC now.');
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
  expect(wordsOf(empty).join(' ')).toContain('USDC is off this wallet, and 0.5 XLM is yours to use again.');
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
  expect(wordsOf(tree).join(' ')).toContain('USDC is off this wallet, and 1.5 XLM is yours to use again.');
  act(() => tree.unmount());
});
