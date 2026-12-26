/** Swap: a price before anything, the least that is accepted, and each end of it. */
import { act, byId, draw, press, SMALL, wordsOf } from '../components/kit/testing';

import { Keypair } from '@stellar/stellar-sdk';

const mockMe = Keypair.random().publicKey();
let mockParams: Record<string, string> = {};
jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual('react');
  return { useRouter: () => ({ back: jest.fn(), canGoBack: () => true }), useFocusEffect: (f: () => void) => useEffect(f, [f]), useLocalSearchParams: () => mockParams };
});
jest.mock('expo-haptics', () => ({ selectionAsync: jest.fn(async () => undefined) }));
jest.mock('expo-status-bar', () => ({ StatusBar: 'StatusBar' }));
jest.mock('react-native-keyboard-controller', () => ({ KeyboardEvents: { addListener: () => ({ remove: () => undefined }) }, useReanimatedKeyboardAnimation: () => ({ height: { value: 0 }, progress: { value: 0 } }) }));
jest.mock('../hooks/useReduceMotion', () => ({ useReduceMotion: () => true }));
jest.mock('../hooks/useNetwork', () => ({ useNetwork: () => ({ networkName: 'testnet' }) }));
jest.mock('../hooks/useTheme', () => ({ useTheme: () => ({ isDark: true }) }));
jest.mock('../hooks/useHiddenAmounts', () => ({ useHiddenAmounts: () => ({ mask: (s: string) => s }) }));
jest.mock('../components/WalletProvider', () => ({ useWallet: () => ({ wallet: { deploy: jest.fn() } }) }));
jest.mock('../services/OnNetwork', () => ({ OnNetwork: ({ children }: { children: (n: string) => unknown }) => children('testnet') }));
const mockRead = jest.fn();
jest.mock('../services/send', () => ({ ...jest.requireActual('../services/send'), readSend: () => mockRead() }));
const mockPrice = jest.fn();
const mockSwap = jest.fn();
jest.mock('../services/swap', () => ({ ...jest.requireActual('../services/swap'), readPrice: (...a: unknown[]) => mockPrice(...a), swap: (...a: unknown[]) => mockSwap(...a) }));

import SwapRoute, { rateOf } from '../app/swap';

const units = (n: number) => BigInt(Math.round(n * 1e7));
const now = (spending: number, wallet = 0) => ({ network: 'testnet', account: mockMe, wallet: null, walletShut: null, walletRead: true, fee: 100n, callRoom: units(0.05), coins: [{ code: 'XLM', issuer: null, name: '', account: units(spending + 1), spending: units(spending), wallet: units(wallet), usd: null }] });
const priceOf = (more: object = {}) => async ({ from, to, pays }: { from: object; to: object; pays: bigint }) => ({
  network: 'testnet', account: mockMe, from, to, pays, gets: pays / 8n, least: (pays / 8n) * 995n / 1000n, at: 1, costs: 0.4, unmeasured: null, refuse: null, fee: '0.00001 XLM', veilFee: null, raw: null, ...more,
});
const drawn: ReturnType<typeof draw>[] = [];
const wait = (ms: number) => act(async () => new Promise((ok) => setTimeout(ok, ms)));
const open = async (phone?: typeof SMALL) => {
  const tree = draw(<SwapRoute />, phone);
  drawn.push(tree);
  await wait(30);
  await wait(600);
  await wait(30);
  return tree;
};
beforeEach(() => {
  mockParams = { from: 'XLM', to: 'USDC', amount: '8' };
  jest.clearAllMocks();
  mockRead.mockResolvedValue(now(100));
  mockPrice.mockImplementation(priceOf());
});
afterEach(() => act(() => drawn.splice(0).forEach((tree) => tree.unmount())));

it.each([undefined, SMALL])('shows the price, then the least that is accepted, then what came back', async (phone) => {
  mockSwap.mockImplementation(async (_price, told) => {
    const ended = { is: 'sent', hash: 'ab', link: 'https://stellar.expert/x', network: 'testnet', value: units(0.99) };
    told(ended);
    return ended;
  });
  const tree = await open(phone);
  // The first USDC of this account keeps 0.5 XLM aside.
  expect(wordsOf(tree)).toEqual(expect.arrayContaining(['99.4999 XLM available', '1 XLM is 0.125 USDC', 'Check it']));
  press(tree, 'swap-next');
  expect(wordsOf(tree)).toEqual(expect.arrayContaining(['Never less than', '0.995 USDC', '0.40%', 'Swap with your passkey']));
  expect(wordsOf(tree).some((w) => w.includes('0.5 XLM of yours aside'))).toBe(true);
  press(tree, 'swap-confirm');
  await wait(20);
  expect(wordsOf(tree)).toEqual(expect.arrayContaining(['Swapped', 'You got', '0.99', '8 XLM']));
});
it('says when there is no way from one coin to the other', async () => {
  mockPrice.mockRejectedValue(new Error('No route from XLM to USDC. Try a different amount or asset.'));
  const tree = await open();
  expect(byId(tree, 'swap-error')).toBeDefined();
  expect(byId(tree, 'swap-next')!.props.accessibilityState.disabled).toBe(true);
});
it('does not make a swap that costs too much of itself', async () => {
  mockPrice.mockImplementation(priceOf({ refuse: 'Order exceeds 5% total impact threshold.' }));
  const tree = await open();
  press(tree, 'swap-next');
  expect(byId(tree, 'swap-confirm')!.props.accessibilityState.disabled).toBe(true);
  expect(wordsOf(tree)).toContain('Order exceeds 5% total impact threshold.');
});
it('a closed passkey prompt leaves the check as it was; a refusal says why', async () => {
  const tree = await open();
  press(tree, 'swap-next');
  mockSwap.mockImplementationOnce(async (_p, told) => (told({ is: 'cancelled', message: 'x' }), { is: 'cancelled' }));
  press(tree, 'swap-confirm');
  await wait(20);
  expect(byId(tree, 'answer')).toBeUndefined();
  mockSwap.mockImplementationOnce(async (_p, told) => (told({ is: 'refused', message: 'The price has moved.' }), { is: 'refused' }));
  press(tree, 'swap-confirm');
  await wait(20);
  expect(wordsOf(tree)).toContain('The price has moved.');
});
it('money in the wallet is moved first', async () => {
  mockRead.mockResolvedValue(now(3, 40));
  expect(wordsOf(await open())).toEqual(expect.arrayContaining(['40 XLM more is in your wallet', 'Move it first']));
});
it('writes a rate with the digits that count', () => {
  expect(rateOf({ pays: units(8), gets: units(1) })).toBe('0.125');
  expect(rateOf({ pays: units(1), gets: units(8.38561234) })).toBe('8.3856');
  expect(rateOf({ pays: units(100), gets: 1234n })).toBe('0.0000012');
});
