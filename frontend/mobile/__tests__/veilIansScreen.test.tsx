/** The figures: what is said beside the price, and what happens to one whose payment nobody confirmed in time. */
import { act, byId, COMMON, draw, press, wordsOf, type Tree } from '../components/kit/testing';

import { Linking } from 'react-native';

const HASH = 'ab'.repeat(32);
const mockBuy = jest.fn();
const mockBecame = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), replace: jest.fn() }),
  useFocusEffect: (effect: () => void) => jest.requireActual('react').useEffect(effect, [effect]),
}));
jest.mock('../hooks/useReduceMotion', () => ({ useReduceMotion: () => true }));
jest.mock('../lib/ownAddresses', () => ({ getOwnAddresses: async () => ({ wallet: 'a wallet', spending: null }), listOwn: () => [] }));
jest.mock('../lib/network', () => ({ ...jest.requireActual('../lib/network'), getNetworkName: () => 'mainnet' }));
jest.mock('../lib/veilIansOwned', () => ({ fetchOwnedVeilIans: async () => [] }));
jest.mock('../lib/veilIans', () => ({
  ...jest.requireActual('../lib/veilIans'),
  collectionContractId: () => 'a collection',
  soldFigures: async () => [1],
  readPurchase: async (address: string) => ({ payer: 'wallet', address, state: { hasName: true, balanceStroops: 90_000_000n, held: 0, priceStroops: 50_000_000n, short: false } }),
  buyFigure: (...args: unknown[]) => mockBuy(...args),
}));
jest.mock('../services/unconfirmed', () => ({ whatBecame: (...args: unknown[]) => mockBecame(...args) }));

import VeilIans from '../app/veil-ians';
import { UNCONFIRMED_MESSAGE, UnconfirmedTransactionError } from '../shared/lib/txUnconfirmed';

const pass = (ms = 50) => act(async () => jest.advanceTimersByTimeAsync(ms));
const until = () => Math.floor(Date.now() / 1000) + 60;
const FIGURE = /^Veil-ian (\d+)\./;
const look = async (tree: Tree, id: number) => {
  const figure = tree.root.findAll((n) => typeof n.props.onPress === 'function' && FIGURE.exec(String(n.props.label))?.[1] === String(id))[0];
  act(() => figure.props.onPress());
  await pass();
};
const buy = (tree: Tree) => byId(tree, 'veil-ians-buy');
const open = async () => {
  const tree = draw(<VeilIans />, COMMON);
  await pass();
  return tree;
};

beforeEach(() => {
  jest.useFakeTimers();
  mockBuy.mockReset();
  mockBecame.mockReset().mockResolvedValue(null);
});
afterEach(() => jest.useRealTimers());

it('says what the network takes for it', async () => {
  const tree = await open();
  await look(tree, 2);
  expect(wordsOf(tree)).toEqual(expect.arrayContaining(['Network fee', 'Usually about 0.1 XLM']));
  expect(wordsOf(tree).join(' ')).not.toContain('Veil pays');
  // One that is taken costs nobody anything.
  press(tree, 'sheet-outside');
  await pass(1_000);
  await look(tree, 1);
  expect(wordsOf(tree)).not.toContain('Network fee');
});

it('shows the transaction that nobody confirmed, and does not offer the figure again meanwhile', async () => {
  const opened = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
  mockBuy.mockRejectedValue(new UnconfirmedTransactionError('Transaction timed out — check status manually.', HASH, until()));
  const tree = await open();
  await look(tree, 2);
  press(tree, 'veil-ians-buy');
  await pass();
  for (const again of [false, true]) {
    if (again) {
      press(tree, 'sheet-outside');
      await pass(1_000);
      await look(tree, 2);
    }
    expect(wordsOf(tree)).toContain(UNCONFIRMED_MESSAGE);
    expect(wordsOf(tree).join(' ')).not.toMatch(/timed out|manually/);
    expect(buy(tree)?.props.accessibilityLabel).toBe('Not known yet');
    press(tree, 'veil-ians-buy');
    expect(mockBuy).toHaveBeenCalledTimes(1);
  }
  press(tree, 'ledger-link');
  expect(opened).toHaveBeenCalledWith(`https://stellar.expert/explorer/public/tx/${HASH}`);

  // Another figure is another purchase.
  press(tree, 'sheet-outside');
  await pass(1_000);
  await look(tree, 3);
  expect(buy(tree)?.props.accessibilityLabel).toBe('Buy it with your passkey');
});

it.each([
  ['went-through', 'This one is yours.', undefined],
  ['did-not', 'It did not go through, so you did not pay for it.', 'Buy it with your passkey'],
])('says what became of it once the network knows: %s', async (became, words, offered) => {
  mockBuy.mockRejectedValue(new UnconfirmedTransactionError('no answer', HASH, until()));
  const tree = await open();
  await look(tree, 2);
  press(tree, 'veil-ians-buy');
  await pass();
  expect(mockBecame).toHaveBeenCalledWith('mainnet', HASH, expect.any(Number));
  mockBecame.mockResolvedValue(became);
  await pass(5_000);
  expect(wordsOf(tree)).toContain(words);
  expect(wordsOf(tree)).not.toContain(UNCONFIRMED_MESSAGE);
  expect(buy(tree)?.props.accessibilityLabel).toBe(offered);
});
