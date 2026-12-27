/** Swap: a price before anything, the least that is accepted, and each end of it. */
import { act, byId, COMMON, draw, press, SMALL, textSize, wordsOf } from '../components/kit/testing';

import { Keypair } from '@stellar/stellar-sdk';

const mockMe = Keypair.random().publicKey();
let mockParams: Record<string, string> = {};
const mockPush = jest.fn();
jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual('react');
  return { useRouter: () => ({ back: jest.fn(), push: (to: string) => mockPush(to), canGoBack: () => true }), useFocusEffect: (f: () => void) => useEffect(f, [f]), useLocalSearchParams: () => mockParams };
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
const mockMove = jest.fn();
jest.mock('../services/money', () => ({ ...jest.requireActual('../services/money'), moveFromWallet: (...a: unknown[]) => mockMove(...a) }));
const mockPrice = jest.fn();
const mockSwap = jest.fn();
const mockSettle = jest.fn();
jest.mock('../services/swap', () => ({ ...jest.requireActual('../services/swap'), readPrice: (...a: unknown[]) => mockPrice(...a), swap: (...a: unknown[]) => mockSwap(...a), settleSwap: (...a: unknown[]) => mockSettle(...a) }));

import SwapRoute, { rateOf } from '../app/swap';
import { hydrateNetwork, setNetwork } from '../lib/network';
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
/** Jest's own clock, which stands until it is told to go on. */
let clock = false;
const wait = (ms: number) => act(async () => (clock ? jest.advanceTimersByTimeAsync(ms) : new Promise((ok) => setTimeout(ok, ms))));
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
it('reads a balance that could not be read again by the button of the page', async () => {
  let read = (_: object) => {};
  mockRead.mockRejectedValueOnce(new Error('Network request failed')).mockReturnValueOnce(new Promise((ok) => (read = ok)));
  const tree = await open();
  expect(wordsOf(tree).filter((w) => w === 'Try again')).toHaveLength(1);
  expect(byId(tree, 'swap-next')!.props.accessibilityState.disabled).toBe(false);
  press(tree, 'swap-next');
  await wait(20);
  expect(wordsOf(tree)).toContain('Reading your balance');
  read(now(100));
  await wait(600);
  await wait(30);
  expect(wordsOf(tree)).toContain('Check it');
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
describe('with some of the coin in the wallet, which has a row of its own', () => {
  const amountOf = (tree: Awaited<ReturnType<typeof open>>) => Math.floor(Object.assign({}, ...[byId(tree, 'swap-amount')!.props.style].flat(Infinity)).height / 1.14);
  const phone = (height: number, top: number, bottom: number) => ({ frame: { x: 0, y: 0, width: height > 900 ? 412 : 360, height }, insets: { top, bottom, left: 0, right: 0 } });
  const moves = (tree: Awaited<ReturnType<typeof open>>) => (tree.root.findAll((n) => !!(n as unknown as { instance: { scrollToEnd?: unknown } }).instance?.scrollToEnd)[0] as unknown as { instance: { scrollToEnd: jest.Mock } }).instance.scrollToEnd.mock.calls.length;
  beforeEach(() => mockRead.mockResolvedValue(now(100, 40)));
  it.each([
    // The largest amount that leaves what one gets above the keys, at text of the usual size and at the largest.
    [800, 52, 24, 1, 72, false],
    [800, 52, 24, 1.3, 48, false],
    [780, 48, 24, 1, 57, false],
    [915, 48, 24, 1, 66, true],
    [915, 32, 48, 1, 59, true],
  ])('a phone %s high with bars of %s and %s and text at %s: the amount is smaller, so that what one gets is above the keys', async (height, top, bottom, text, size, parts) => {
    textSize(text);
    const tree = await open(phone(height, top, bottom));
    expect(wordsOf(tree)).toContain('40 XLM more is in your wallet');
    expect([amountOf(tree), !!byId(tree, 'part-50')]).toEqual([size, parts]);
  });
  it('where even the smallest amount leaves too little, the page moves by itself', async () => {
    textSize(1);
    const tree = await open(phone(720, 24, 24));
    await wait(80);
    const before = moves(tree);
    mockRead.mockResolvedValue(now(100));
    const without = await open(phone(720, 24, 24));
    await wait(80);
    expect([before > 0, moves(without) - before]).toEqual([true, 0]);
  });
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
  mockPrice.mockRejectedValue(new Error('There is no way from XLM to USDC just now. Try another sum or another coin.'));
  const failed = await open(COMMON);
  await wait(80);
  expect(wordsOf(failed)).toContain('There is no way from XLM to USDC just now. Try another sum or another coin.');
  expect(ends(failed)).toBe(moved + 2);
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
describe('what is said about the balance under what is available', () => {
  const [, dollar] = swapCoins('mainnet');
  const NOT_COUNTED = 'What is in your wallet’s contract could not be read just now, so it is not counted.';
  const NOT_READ = 'Your wallet could not be read';
  const button = (tree: Awaited<ReturnType<typeof open>>) => [byId(tree, 'swap-next')!.props.accessibilityLabel, !!byId(tree, 'swap-next')!.props.accessibilityState.disabled];
  const has = (xlm: number, usdc: number, more: object = {}) => ({ ...now(xlm), network: 'mainnet', lines: [coinKey(dollar)], walletRead: false, coins: [...now(xlm).coins, held(dollar, usdc)], ...more });
  beforeEach(() => (mockNetwork = 'mainnet'));
  it.each([
    ['XLM', 'XLM 8 USDC', has(2, 0), '1.99 XLM available'],
    ['USDC', 'USDC 8 XLM', has(2, 1), '1 USDC available'],
    ['USDC that only the wallet may hold', 'USDC 8 XLM', has(2, 0, { lines: [], coins: now(2).coins }), '0 USDC available'],
    ['the XLM beside another coin', 'USDC 1 EURC', has(0.1, 5), '5 USDC available'],
  ])('says that the wallet could not be read where a sum may be in it: %s', async (_what, asked, money, available) => {
    const [from, amount, to] = asked.split(' ');
    mockParams = { from, to, amount };
    mockRead.mockResolvedValue(money);
    const tree = await open(COMMON);
    expect(wordsOf(tree)).toEqual(expect.arrayContaining([available, NOT_COUNTED]));
    expect(button(tree)).toEqual([NOT_READ, true]);
    expect(wordsOf(tree)).not.toContain('Put more XLM in first');
  });
  it('and swaps what is here without it', async () => {
    mockRead.mockResolvedValue(has(20, 0));
    const tree = await open(COMMON);
    expect(wordsOf(tree)).toContain(NOT_COUNTED);
    expect(button(tree)).toEqual(['Check it', false]);
    mockRead.mockResolvedValue(has(20, 0, { walletRead: true }));
    expect(wordsOf(await open(COMMON))).not.toContain(NOT_COUNTED);
  });
  it('names what a wallet that the website made holds, when more is typed than is here', async () => {
    mockParams = { from: 'USDC', to: 'XLM', amount: '8' };
    const shut = (usdc: number) => has(2, 0, { walletRead: true, walletShut: 'Open it on the website.', coins: [...now(2).coins, held(dollar, usdc, 50)] });
    mockRead.mockResolvedValue(shut(4));
    const tree = await open(COMMON);
    expect(wordsOf(tree)).toContain('50 USDC more is in your wallet. Open it on the website.');
    expect(button(tree)).toEqual(['More than you have', true]);
    // What is here is enough: the room is for what one gets.
    mockRead.mockResolvedValue(shut(9));
    expect(wordsOf(await open(COMMON)).join(' ')).not.toContain('more is in your wallet');
  });
  it('and where the XLM is that it needs, or leads to where more comes in', async () => {
    mockParams = { from: 'USDC', to: 'EURC', amount: '1' };
    const shut = (xlm: number) => has(0.1, 5, { walletRead: true, walletShut: 'Open it on the website.', coins: [...now(0.1, xlm).coins, held(dollar, 5)] });
    const [there, more] = ['3 XLM more is in your wallet. Open it on the website.', 'Put more XLM in first'];
    for (const [xlm, says, not] of [[3, there, more], [0, more, there]] as const) {
      mockRead.mockResolvedValue(shut(xlm));
      const tree = await open(COMMON);
      expect(wordsOf(tree)).toContain(says);
      expect(wordsOf(tree)).not.toContain(not);
      expect(button(tree)).toEqual(['It needs 0.6 XLM too', true]);
    }
  });
  it('and from when it is, when it could not be read again', async () => {
    jest.useFakeTimers();
    clock = true;
    const tree = await open(COMMON);
    mockRead.mockRejectedValue(new Error('Stellar did not answer.'));
    await wait(31_000);
    expect(wordsOf(tree).filter((w) => w.startsWith('Veil could not read your balance just now, so this is from today, '))).toHaveLength(1);
    act(() => drawn.splice(0).forEach((one) => one.unmount()));
    clock = false;
    jest.useRealTimers();
  });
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
describe('money in both places', () => {
  const [, dollar] = swapCoins('mainnet');
  type Both = { /** XLM that is free in the spending account. */ free: number; usdc?: number; /** In the wallet. */ xlm?: number; dollars?: number; /** USDC is on in the spending account. */ on?: boolean; unmade?: boolean; unopened?: boolean };
  /** The two places as the ledger has them. A move out of the wallet takes all that it may cost. */
  const ledger = ({ free, usdc = 0, xlm = 0, dollars = 0, on = true, unmade = false, unopened }: Both) => {
    const has = { free: units(free), usdc: units(usdc), xlm: units(xlm), dollars: units(dollars) };
    mockRead.mockImplementation(async () => ({
      ...now(0), network: 'mainnet', fee: 100_000n, unmade, unopened, lines: on ? [coinKey(dollar)] : [],
      coins: [
        { ...held({ code: 'XLM', issuer: null }, 0), account: has.free + units(1), spending: has.free > 100_000n ? has.free - 100_000n : 0n, wallet: has.xlm },
        ...(has.usdc + has.dollars > 0n ? [{ ...held(dollar, 0), account: has.usdc, spending: has.usdc, wallet: has.dollars }] : []),
      ],
    }));
    mockMove.mockImplementation(async (_ticket, { coin, amount }: { coin: string; amount: bigint }) => {
      const costs = units(0.03) + (unmade ? units(0.12) : 0n) + (coin === 'USDC' && !on ? units(0.51) : 0n);
      if (has.free < costs || amount > (coin === 'USDC' ? has.dollars : has.xlm)) throw new Error(`${coin} cannot be moved`);
      has.free -= costs;
      if (coin === 'USDC') [has.usdc, has.dollars, on] = [has.usdc + amount, has.dollars - amount, true];
      else [has.free, has.xlm] = [has.free + amount, has.xlm - amount];
      unmade = false;
      return { is: 'sent' };
    });
  };
  const label = (tree: Awaited<ReturnType<typeof open>>) => byId(tree, 'swap-next')!.props.accessibilityLabel as string;
  const dead = (tree: Awaited<ReturnType<typeof open>>) => !!byId(tree, 'swap-next')!.props.accessibilityState.disabled;
  /** Moves for as long as the button says so: what the sheet asks and what is said after it, and then the button. */
  const through = async (tree: Awaited<ReturnType<typeof open>>) => {
    const said: string[] = [];
    for (let moves = 0; label(tree) === 'Move it first' && moves < 4; moves++) {
      press(tree, 'swap-next');
      await wait(5);
      said.push(...wordsOf(tree).filter((w) => /^Move .*\?$/.test(w)));
      press(tree, 'move-first-go');
      await wait(30);
      said.push(byId(tree, 'said')!.children.join(''));
    }
    return [...said, label(tree)];
  };
  beforeAll(() => hydrateNetwork().then(() => setNetwork('mainnet')));
  beforeEach(() => {
    [mockNetwork, clock] = ['mainnet', true];
    jest.useFakeTimers();
  });
  afterEach(() => {
    act(() => drawn.splice(0).forEach((tree) => tree.unmount()));
    clock = false;
    jest.useRealTimers();
  });
  afterAll(() => setNetwork('testnet'));

  const READY = 'It is moved, and ready to swap.';
  const THEN = 'The XLM is moved. Now move the USDC.';
  it.each([
    // The first USDC keeps 0.6 XLM free, and a move takes up to 0.03 of it.
    ['5 XLM for the first USDC', 'XLM 5 USDC', { free: 0.3, xlm: 10, on: false }, ['Move 5.33 XLM?', READY, 'Check it']],
    ['the same for USDC that is on', 'XLM 5 USDC', { free: 0.3, xlm: 10 }, ['Move 4.75 XLM?', READY, 'Check it']],
    ['the same with a wallet that was never used', 'XLM 5 USDC', { free: 0.3, xlm: 10, on: false, unmade: true }, ['Move 5.45 XLM?', READY, 'Check it']],
    ['less in both places than it takes', 'XLM 5 USDC', { free: 0.5, xlm: 4.9, on: false }, ['More than you have']],
    ['too little for any first USDC', 'XLM 5 USDC', { free: 0.3, xlm: 0.2, on: false }, ['It needs 0.6 XLM too']],
    ['too little here for a move', 'XLM 5 USDC', { free: 0.02, xlm: 10 }, ['It needs 0.03 XLM too']],
    ['XLM beside another coin', 'USDC 10 EURC', { free: 0.3, usdc: 25, xlm: 10 }, ['Move 0.33 XLM?', READY, 'Check it']],
    ['XLM and then the coin', 'USDC 10 EURC', { free: 0.3, dollars: 50, xlm: 10 }, ['Move 0.36 XLM?', THEN, 'Move 10 USDC?', READY, 'Check it']],
    ['the same with a wallet that was never used', 'USDC 10 EURC', { free: 0.3, dollars: 50, xlm: 10, unmade: true }, ['Move 0.6 XLM?', THEN, 'Move 10 USDC?', READY, 'Check it']],
    ['XLM, and then USDC that turns on with its move', 'USDC 10 XLM', { free: 0.3, dollars: 50, xlm: 10, on: false }, ['Move 0.29 XLM?', THEN, 'Move 10 USDC?', READY, 'Check it']],
    ['only the coin', 'USDC 10 EURC', { free: 0.63, usdc: 4, dollars: 50 }, ['Move 6 USDC?', READY, 'Check it']],
    ['XLM that is nowhere, with the coin here', 'USDC 10 EURC', { free: 0.3, usdc: 25 }, ['It needs 0.6 XLM too']],
    ['XLM that is nowhere, before the coin is moved', 'USDC 10 EURC', { free: 0.3, dollars: 50 }, ['It needs 0.63 XLM too']],
    ['XLM that the move of the coin would use up', 'USDC 10 EURC', { free: 0.61, dollars: 50 }, ['It needs 0.63 XLM too']],
    ['more of the coin than there is', 'USDC 60 EURC', { free: 0.3, usdc: 5, dollars: 50, xlm: 10 }, ['More than you have']],
  ] as [string, string, Both, string[]][])('moves all that is missing, or says what is nowhere: %s', async (_what, asked, money, says) => {
    const [from, amount, to] = asked.split(' ');
    mockParams = { from, to, amount };
    ledger(money);
    const tree = await open();
    if (says.length === 1) expect(dead(tree)).toBe(true);
    expect(await through(tree)).toEqual(says);
    expect(dead(tree)).toBe(says.length === 1);
    expect(mockMove).toHaveBeenCalledTimes((says.length - 1) / 2);
  });
  it.each([
    ['XLM 5 USDC', { free: 0.02, xlm: 10 }, 'It needs 0.03 XLM too'],
    ['USDC 10 EURC', { free: 0.3, usdc: 25 }, 'It needs 0.6 XLM too'],
    ['USDC 10 EURC', { free: 0.3, dollars: 50 }, 'It needs 0.63 XLM too'],
    ['USDC 5 EURC', { free: 0, dollars: 50, on: false, unmade: true, unopened: true }, 'It needs 2.26 XLM too'],
  ] as [string, Both, string][])('leads to where XLM comes in when there is too little of it, and moves nothing before: %s with %j', async (asked, money, named) => {
    const [from, amount, to] = asked.split(' ');
    mockParams = { from, to, amount };
    ledger(money);
    const tree = await open(COMMON);
    expect([label(tree), dead(tree)]).toEqual([named, true]);
    expect(wordsOf(tree).join(' ')).not.toContain('more is in your wallet');
    press(tree, 'Put more XLM in first. Receive');
    expect(mockPush.mock.calls).toEqual([['/receive']]);
  });
  it.each([
    ['there is enough of it', 'XLM 5 USDC', { free: 10 }],
    ['some is moved first', 'XLM 5 USDC', { free: 0.3, xlm: 10 }],
    ['the coin is what there is too little of', 'USDC 60 EURC', { free: 0.3, usdc: 5, dollars: 50, xlm: 10 }],
    ['nothing is typed', 'USDC  EURC', { free: 0.3, usdc: 25 }],
  ] as [string, string, Both][])('and does not when %s', async (_what, asked, money) => {
    const [from, amount, to] = asked.split(' ');
    mockParams = { from, to, amount };
    ledger(money);
    expect(wordsOf(await open(COMMON))).not.toContain('Put more XLM in first');
  });
  it.each([
    ['USDC 5 XLM', { dollars: 50 }, 'It needs 1.68 XLM too', ['Move 5 USDC?', READY, 'Check it']],
    ['USDC 5 EURC', { dollars: 50 }, 'It needs 2.26 XLM too', ['Move 5 USDC?', READY, 'Check it']],
    ['XLM 5 EURC', { xlm: 50 }, 'It needs 1.15 XLM too', ['Move 5.6 XLM?', READY, 'Check it']],
  ])('names the 1 XLM that opens the spending account with the rest, and goes on once it is there: %s', async (asked, inWallet, named, says) => {
    const [from, amount, to] = asked.split(' ');
    mockParams = { from, to, amount };
    ledger({ free: 0, ...inWallet, on: false, unmade: true, unopened: true });
    const before = await open();
    expect([label(before), dead(before)]).toEqual([named, true]);
    // 1 of it stays in the account.
    ledger({ free: parseFloat(named.replace(/^\D+/, '')) - 1, ...inWallet, on: false, unmade: true });
    const tree = await open();
    expect(await through(tree)).toEqual(says);
    expect(dead(tree)).toBe(false);
  });
  it('says why XLM is moved for another coin, and why the coin is', async () => {
    mockParams = { from: 'USDC', to: 'EURC', amount: '10' };
    ledger({ free: 0.3, dollars: 50, xlm: 10 });
    const tree = await open();
    press(tree, 'swap-next');
    await wait(5);
    expect(wordsOf(tree)).toContain('A swap needs XLM beside the money, and your wallet’s contract holds it. It stays yours, and your passkey moves it.');
    press(tree, 'move-first-go');
    await wait(30);
    press(tree, 'swap-next');
    await wait(5);
    expect(wordsOf(tree)).toContain('Your wallet’s contract holds it, and a swap leaves from your spending account. It stays yours, and your passkey moves it.');
  });
  it('while money is moved the sheet names that move, also when the balance is read again meanwhile', async () => {
    mockParams = { from: 'USDC', to: 'EURC', amount: '10' };
    ledger({ free: 0.3, dollars: 50, xlm: 10 });
    const move = mockMove.getMockImplementation()!;
    let end = () => {};
    mockMove.mockImplementation(async (ticket, what, told: (doing: { is: string }) => void) => {
      told({ is: 'sending' });
      const ended = await move(ticket, what);
      await new Promise<void>((ok) => (end = ok));
      told(ended);
      return ended;
    });
    const tree = await open();
    press(tree, 'swap-next');
    await wait(5);
    press(tree, 'move-first-go');
    await wait(31_000);
    expect(wordsOf(tree)).toEqual(expect.arrayContaining(['Move 0.36 XLM?', 'Moving it']));
    end();
    await wait(30);
    expect(byId(tree, 'said')!.children.join('')).toBe(THEN);
    press(tree, 'swap-next');
    await wait(5);
    expect(wordsOf(tree)).toEqual(expect.arrayContaining(['Move 10 USDC?', 'Move it with your passkey']));
  });
  it('and while nobody knows whether it was moved, until the sheet is closed', async () => {
    mockParams = { from: 'USDC', to: 'EURC', amount: '10' };
    ledger({ free: 0.3, dollars: 50, xlm: 10 });
    const move = mockMove.getMockImplementation()!;
    mockMove.mockImplementation(async (ticket, what, told: (doing: object) => void) => {
      await move(ticket, what);
      const ended = { is: 'unknown', message: 'It may still go through.', link: null };
      told(ended);
      return ended;
    });
    const tree = await open();
    press(tree, 'swap-next');
    await wait(5);
    press(tree, 'move-first-go');
    await wait(31_000);
    expect(wordsOf(tree)).toEqual(expect.arrayContaining(['Move 0.36 XLM?', 'It may still go through.', 'Not known yet']));
    press(tree, 'sheet-outside');
    await wait(400);
    press(tree, 'swap-next');
    await wait(5);
    expect(wordsOf(tree)).toEqual(expect.arrayContaining(['Move 10 USDC?', 'Move it with your passkey']));
  });
  it('after a move the button waits for the balance, and then says what comes next', async () => {
    mockParams = { from: 'USDC', to: 'EURC', amount: '10' };
    ledger({ free: 0.3, dollars: 50, xlm: 10 });
    const tree = await open();
    const read = mockRead.getMockImplementation()!;
    mockRead.mockImplementation(() => new Promise((ok) => setTimeout(() => ok(read()), 2_000)));
    press(tree, 'swap-next');
    await wait(5);
    press(tree, 'move-first-go');
    await wait(1_000);
    expect(byId(tree, 'said')!.children.join('')).toBe(THEN);
    expect([label(tree), dead(tree)]).toEqual(['Reading your balance', true]);
    await wait(1_100);
    expect([label(tree), dead(tree)]).toEqual(['Move it first', false]);
    press(tree, 'swap-next');
    await wait(5);
    expect(wordsOf(tree)).toContain('Move 10 USDC?');
  });
  it('of money that is moved with nothing typed it only says that it is moved', async () => {
    mockParams = { from: 'USDC', to: 'EURC', amount: '' };
    ledger({ free: 0.3, dollars: 50 });
    const tree = await open();
    press(tree, '50 USDC more is in your wallet. Move it');
    await wait(5);
    expect(wordsOf(tree)).toContain('Move 50 USDC?');
    press(tree, 'move-first-go');
    await wait(30);
    expect(byId(tree, 'said')!.children.join('')).toBe('It is moved.');
  });
  it.each([
    // [free XLM, USDC is on, what is available, half of it, Max]
    [5, true, '4.98 XLM available', '2.45', '4.9'],
    [5, false, '4.4 XLM available', '2.2', '4.4'],
    [0.1, true, '0.08 XLM available', '', ''],
    [0.05, true, '0.03 XLM available', '', ''],
  ])('of %s XLM the parts leave 0.1 here for what comes after, and a sum that is typed may take more', async (free, on, available, half, all) => {
    mockParams = { from: 'XLM', to: 'USDC', amount: '' };
    ledger({ free, on, usdc: on ? 1 : 0 });
    const tree = await open();
    const typed = () => /^Amount: (\S+)/.exec(byId(tree, 'swap-amount')!.props.accessibilityLabel)![1].replace(/^0$/, '');
    expect(wordsOf(tree)).toContain(available);
    press(tree, 'part-50');
    expect(typed()).toBe(half);
    press(tree, 'part-100');
    expect(typed()).toBe(all);
    mockParams = { from: 'XLM', to: 'USDC', amount: available.split(' ')[0] };
    expect(label(await open())).toBe('Check it');
  });
});
it('writes a rate with the digits that count', () => {
  expect(rateOf({ pays: units(8), gets: units(1) })).toBe('0.125');
  expect(rateOf({ pays: units(1), gets: units(8.38561234) })).toBe('8.3856');
  expect(rateOf({ pays: units(100), gets: 1234n })).toBe('0.0000012');
});
