/** Swap: a price before anything, the least that is accepted, and each end of it. */
import { act, byId, COMMON, draw, press, SMALL, textSize, wordsOf } from '../components/kit/testing';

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
let mockNetwork = 'testnet';
jest.mock('../services/OnNetwork', () => ({ OnNetwork: ({ children }: { children: (n: string) => unknown }) => children(mockNetwork) }));
const mockRead = jest.fn();
jest.mock('../services/send', () => ({ ...jest.requireActual('../services/send'), readSend: () => mockRead() }));
const mockPrice = jest.fn();
const mockSwap = jest.fn();
const mockSettle = jest.fn();
jest.mock('../services/swap', () => ({ ...jest.requireActual('../services/swap'), readPrice: (...a: unknown[]) => mockPrice(...a), swap: (...a: unknown[]) => mockSwap(...a), settleSwap: (...a: unknown[]) => mockSettle(...a) }));

import SwapRoute, { rateOf } from '../app/swap';
import { coinKey } from '../services/send';
import { swapCoins } from '../services/swap';

const units = (n: number) => BigInt(Math.round(n * 1e7));
const usdc = swapCoins('testnet')[1];
const held = (coin: object, spending: number, wallet = 0) => ({ ...coin, name: '', account: units(spending), spending: units(spending), wallet: units(wallet), usd: null });
const now = (spending: number, wallet = 0) => ({ network: 'testnet', account: mockMe, lines: [] as string[], wallet: null, walletShut: null, walletRead: true, fee: 100n, callRoom: units(0.05), coins: [{ ...held({ code: 'XLM', issuer: null }, spending, wallet), account: units(spending + 1) }] });
const priceOf = (more: object = {}) => async ({ from, to, pays }: { from: object; to: object; pays: bigint }) => ({
  network: 'testnet', account: mockMe, from, to, pays, gets: pays / 8n, least: (pays / 8n) * 995n / 1000n, at: 1, costs: 0.4, warn: null, refuse: null, fee: '0.00001 XLM', exchangeFee: null, kept: 0n, veilFee: null, first: false, raw: null, ...more,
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
  mockNetwork = 'testnet';
  jest.clearAllMocks();
  mockRead.mockResolvedValue(now(100));
  mockPrice.mockImplementation(priceOf());
});
afterEach(() => act(() => drawn.splice(0).forEach((tree) => tree.unmount())));

it.each([undefined, SMALL])('shows the price, then the least that is accepted, then what came back', async (phone) => {
  mockNetwork = 'mainnet';
  mockSwap.mockImplementation(async (_price, told) => {
    const ended = { is: 'sent', hash: 'ab', link: 'https://stellar.expert/x', network: 'testnet', value: units(0.99) };
    told(ended);
    return ended;
  });
  const tree = await open(phone);
  // With the first USDC of this account 0.6 XLM stay free: 0.5 are kept aside for it, the rest is for the network.
  expect(wordsOf(tree)).toEqual(expect.arrayContaining(['99.4 XLM available', '1 XLM is 0.125 USDC', 'Check it']));
  press(tree, 'swap-next');
  expect(wordsOf(tree)).toEqual(expect.arrayContaining(['Never less than', '0.995 USDC', 'Lost against the market price', '0.40%', 'Swap with your passkey']));
  expect(byId(tree, 'swap-warning')).toBeUndefined();
  expect(wordsOf(tree).some((w) => w.includes('0.5 XLM of yours aside'))).toBe(true);
  press(tree, 'swap-confirm');
  await wait(20);
  expect(wordsOf(tree)).toEqual(expect.arrayContaining(['Swapped', 'You got', '0.99', '8 XLM']));
});
it('says what the exchange keeps, and nothing of it where the exchange has no part', async () => {
  mockPrice.mockImplementation(priceOf({ exchangeFee: '0.008 XLM, in the price' }));
  const tree = await open();
  press(tree, 'swap-next');
  expect(wordsOf(tree)).toEqual(expect.arrayContaining(['Exchange fee', '0.008 XLM, in the price']));
  mockPrice.mockImplementation(priceOf());
  const without = await open();
  press(without, 'swap-next');
  expect(wordsOf(without)).not.toContain('Exchange fee');
});
it('says when there is no way from one coin to the other', async () => {
  mockPrice.mockRejectedValue(new Error('There is no way from XLM to USDC just now.'));
  const tree = await open();
  expect(byId(tree, 'swap-error')).toBeDefined();
  expect(wordsOf(tree)).toContain('There is no way from XLM to USDC just now.');
  expect(byId(tree, 'swap-next')!.props.accessibilityState.disabled).toBe(true);
});
it('does not make a swap that is far worse than the market price, and says so at once', async () => {
  mockPrice.mockImplementation(priceOf({ costs: 50.18, refuse: 'This price is 50.18% worse than the market price.' }));
  const tree = await open();
  expect(byId(tree, 'swap-error')).toBeDefined();
  expect(wordsOf(tree)).toContain('This price is 50.18% worse than the market price.');
  press(tree, 'swap-next');
  expect(byId(tree, 'swap-confirm')!.props.accessibilityState.disabled).toBe(true);
  expect(wordsOf(tree)).toContain('This price is 50.18% worse than the market price.');
});
it.each([undefined, SMALL])('warns on the form and on the check of one that loses some of it, and lets it be made', async (phone) => {
  mockNetwork = 'mainnet';
  mockPrice.mockImplementation(priceOf({ costs: 2.22, warn: 'You get 2.22% less than at the market price.' }));
  const tree = await open(phone);
  expect(byId(tree, 'swap-warning')).toBeDefined();
  expect(wordsOf(tree)).toContain('You get 2.22% less than at the market price.');
  press(tree, 'swap-next');
  expect(byId(tree, 'swap-warning')).toBeDefined();
  expect(wordsOf(tree)).toEqual(expect.arrayContaining(['You get 2.22% less than at the market price.', '2.22%']));
  expect(byId(tree, 'swap-confirm')!.props.accessibilityState.disabled).toBeFalsy();
});
it.each([undefined, SMALL])('says on the form and on the check that the market price is not known when it is not, whatever the reason', async (phone) => {
  const says = 'Veil could not work out the market price just now, so it cannot tell whether this one is good.';
  mockNetwork = 'mainnet';
  expect(wordsOf(await open(phone))).not.toContain(says);
  mockPrice.mockImplementation(priceOf({ costs: null }));
  const tree = await open(phone);
  expect(wordsOf(tree)).toEqual(expect.arrayContaining([says, 'Check it']));
  press(tree, 'swap-next');
  expect(wordsOf(tree)).toEqual(expect.arrayContaining(['Lost against the market price', 'Not known', says]));
  expect(byId(tree, 'swap-confirm')!.props.accessibilityState.disabled).toBeFalsy();
});
it('says of test money that its prices are made up, and compares them with no market', async () => {
  mockPrice.mockImplementation(priceOf({ costs: null }));
  const tree = await open();
  expect(wordsOf(tree)).toContain('1 XLM is 0.125 USDC, a made-up price');
  press(tree, 'swap-next');
  expect(wordsOf(tree)).toEqual(expect.arrayContaining(['1 XLM is 0.125 USDC', 'Prices of test money are made up.']));
  expect(wordsOf(tree).join(' ')).not.toMatch(/market price|Not known/);
});
it('has room on the most common phone for what one gets, with the row of parts still there; a smaller one gives that row up', async () => {
  textSize(1);
  const sizeOf = (tree: Awaited<ReturnType<typeof open>>) => Object.assign({}, ...[byId(tree, 'swap-amount')!.props.style].flat(Infinity)).height;
  const common = await open(COMMON);
  expect([sizeOf(common), !!byId(common, 'part-50')]).toEqual([Math.ceil(79 * 1.14), true]);
  const small = await open(SMALL);
  expect([sizeOf(small), !!byId(small, 'part-50')]).toEqual([Math.ceil(61 * 1.14), false]);
});
it('moves until what is said about the price is above the keys, once for each amount; a price alone moves nothing where it fits', async () => {
  textSize(1);
  const ends = (tree: Awaited<ReturnType<typeof open>>) => (tree.root.findAll((n) => !!(n as unknown as { instance: { scrollToEnd?: unknown } }).instance?.scrollToEnd)[0] as unknown as { instance: { scrollToEnd: jest.Mock } }).instance.scrollToEnd.mock.calls.length;
  mockNetwork = 'mainnet';
  mockPrice.mockImplementation(priceOf({ costs: 2.22, warn: 'You get 2.22% less than at the market price.' }));
  const tree = await open(COMMON);
  await wait(80);
  const moved = ends(tree);
  expect(moved).toBeGreaterThan(0);
  await wait(80);
  expect(ends(tree)).toBe(moved);
  press(tree, 'key-0');
  await wait(700);
  await wait(80);
  expect(ends(tree)).toBe(moved + 1);
  // Jest's scroll views share their counters.
  mockPrice.mockImplementation(priceOf());
  const before = ends(tree);
  await open(COMMON);
  await wait(80);
  expect(ends(tree)).toBe(before);
  // On the very smallest phone what one gets is under the keys until the page moves.
  await open({ ...SMALL, frame: { ...SMALL.frame, height: 640 } });
  await wait(80);
  expect(ends(tree)).toBe(before + 1);
});
it('a coin that is on, with nothing in it, keeps no 0.5 XLM aside a second time; one that only the wallet holds does', async () => {
  mockRead.mockResolvedValue({ ...now(100), lines: [coinKey(usdc)] });
  const tree = await open();
  expect(wordsOf(tree)).toContain('99.99 XLM available');
  press(tree, 'swap-next');
  expect(wordsOf(tree).some((w) => w.includes('for the first time'))).toBe(false);
  const { coins, ...rest } = now(100);
  mockRead.mockResolvedValue({ ...rest, coins: [...coins, held(usdc, 0, 5)] });
  const inWallet = await open();
  expect(wordsOf(inWallet)).toContain('99.4 XLM available');
  press(inWallet, 'swap-next');
  expect(wordsOf(inWallet).some((w) => w.includes('for the first time'))).toBe(true);
});
it('says how much XLM it takes to swap another coin', async () => {
  mockParams = { from: 'USDC', to: 'XLM', amount: '1' };
  const has = (xlm: number) => ({ ...now(xlm), lines: [coinKey(usdc)], coins: [...now(xlm).coins, held(usdc, 5)] });
  // What can be spent is without one fee of 0.00001 already.
  mockRead.mockResolvedValue(has(0.0099999));
  const tree = await open();
  expect(wordsOf(tree)).toContain('It needs 0.01001 XLM too');
  expect(byId(tree, 'swap-next')!.props.accessibilityState.disabled).toBe(true);
  mockRead.mockResolvedValue(has(0.01));
  expect(wordsOf(await open())).toContain('Check it');
});
it('says it too when XLM is what is paid, and there is not enough beside it for a new coin', async () => {
  mockParams = { from: 'XLM', to: 'USDC', amount: '0.1' };
  mockRead.mockResolvedValue(now(0.5));
  const tree = await open();
  expect(wordsOf(tree)).toEqual(expect.arrayContaining(['0 XLM available', 'It needs 0.6 XLM too']));
  expect(byId(tree, 'swap-next')!.props.accessibilityState.disabled).toBe(true);
  // With enough for the coin, what is too much is the sum.
  mockRead.mockResolvedValue(now(0.65));
  expect(wordsOf(await open())).toContain('More than you have');
  mockRead.mockResolvedValue(now(0.7));
  expect(wordsOf(await open())).toContain('Check it');
});
it('puts the new price in the place of one that has moved, and swaps at that', async () => {
  const tree = await open();
  press(tree, 'swap-next');
  expect(wordsOf(tree)).toEqual(expect.arrayContaining(['0.995 USDC', '1 XLM is 0.125 USDC']));
  mockSwap.mockImplementationOnce(async (shown, told, moved) => {
    moved({ ...shown, gets: units(0.8), least: units(0.796) });
    told({ is: 'refused', message: 'The price has moved.' });
    return { is: 'refused' };
  });
  press(tree, 'swap-confirm');
  await wait(20);
  expect(wordsOf(tree)).toEqual(expect.arrayContaining(['The price has moved.', '0.8 USDC', '0.796 USDC', '1 XLM is 0.1 USDC']));
  expect(wordsOf(tree)).not.toContain('0.995 USDC');
  press(tree, 'swap-confirm');
  await wait(20);
  expect(mockSwap.mock.calls[1][0]).toMatchObject({ gets: units(0.8), least: units(0.796) });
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
it.each([[true, 1], [false, 0]])('one that nobody confirmed and that did not go through: a coin that was turned on for it (%s) is spoken of', async (on, times) => {
  mockPrice.mockImplementation(priceOf({ first: true }));
  mockSwap.mockImplementation(async (_price, told) => {
    const ended = { is: 'unknown', hash: 'ab', link: null, network: 'testnet', until: 1, message: 'Nobody knows yet.' };
    told({ is: 'sending' });
    await new Promise((ok) => setTimeout(ok, 10));
    told(ended);
    return ended;
  });
  mockSettle.mockResolvedValue('did-not');
  const tree = await open();
  press(tree, 'swap-next');
  mockRead.mockResolvedValue({ ...now(99), lines: on ? [coinKey(usdc)] : [] });
  press(tree, 'swap-confirm');
  // It is not known, then what the account has is read again, then it is asked what became of it.
  for (const ms of [30, 30, 3_100]) await wait(ms);
  const [said] = wordsOf(tree).filter((w) => w.startsWith('It did not go through, and nothing was swapped.'));
  expect(said.split('USDC is turned on now, and 0.5 XLM of yours is set aside for it.')).toHaveLength(times + 1);
}, 15_000);
it('money in the wallet is moved first', async () => {
  mockRead.mockResolvedValue(now(3, 40));
  expect(wordsOf(await open())).toEqual(expect.arrayContaining(['40 XLM more is in your wallet', 'Move it first']));
});
it('and only when that is enough for the swap, with what the move takes', async () => {
  // Of the 3 XLM here 0.6 stay free for the first USDC, so 5.6 are missing, and the move takes up to 0.03.
  mockRead.mockResolvedValue(now(3, 5.62));
  expect(wordsOf(await open())).toContain('More than you have');
  mockRead.mockResolvedValue(now(3, 5.64));
  expect(wordsOf(await open())).toContain('Move it first');
});
it('writes a rate with the digits that count', () => {
  expect(rateOf({ pays: units(8), gets: units(1) })).toBe('0.125');
  expect(rateOf({ pays: units(1), gets: units(8.38561234) })).toBe('8.3856');
  expect(rateOf({ pays: units(100), gets: 1234n })).toBe('0.0000012');
});
