import { act, byId, byLabel, draw, press, SMALL, wordsOf, type Tree } from '../../kit/testing';

import type { PoolNow, PoolsNow } from '../../../services/pools';
import { forgetReads } from '../../../services/lastRead';
import { Pools } from '../Pools';
import { bothWords, priceWords } from '../words';

let mockNetwork = 'testnet';
jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual('react');
  return { useRouter: () => ({ canGoBack: () => true, back: jest.fn() }), useFocusEffect: (effect: () => void) => useEffect(effect, [effect]) };
});
jest.mock('expo-haptics', () => ({ selectionAsync: jest.fn(async () => undefined) }));
jest.mock('expo-status-bar', () => ({ StatusBar: 'StatusBar' }));
jest.mock('react-native-keyboard-controller', () => ({ KeyboardEvents: { addListener: () => ({ remove: () => undefined }) }, useReanimatedKeyboardAnimation: () => ({ height: { value: 0 }, progress: { value: 0 } }) }));
jest.mock('../../../hooks/useReduceMotion', () => ({ useReduceMotion: () => true }));
jest.mock('../../../hooks/useNetwork', () => ({ useNetwork: () => ({ networkName: mockNetwork }) }));
jest.mock('../../../hooks/useTheme', () => ({ useTheme: () => ({ isDark: true }) }));
jest.mock('../../../hooks/useCurrency', () => ({ useCurrency: () => ({ currency: 'USD', rate: 1 }) }));
jest.mock('../../WalletProvider', () => ({ useWallet: () => ({ wallet: { deploy: jest.fn() } }) }));
jest.mock('../../../services/OnNetwork', () => ({ OnNetwork: ({ children }: { children: (network: string) => unknown }) => children(mockNetwork) }));

const mock = { pools: jest.fn(), money: jest.fn(), put: jest.fn(), out: jest.fn(), settle: jest.fn(), usdc: jest.fn() };
jest.mock('../../../services/pools', () => ({
  ...jest.requireActual('../../../services/pools'),
  readPools: (...a: unknown[]) => mock.pools(...a),
  putIn: (...a: unknown[]) => mock.put(...a),
  takeOut: (...a: unknown[]) => mock.out(...a),
  settlePools: (...a: unknown[]) => mock.settle(...a),
}));
jest.mock('../../../services/perps', () => ({ ...jest.requireActual('../../../services/perps'), getUsdcForPerps: (...a: unknown[]) => mock.usdc(...a) }));
jest.mock('../../../services/money', () => ({ ...jest.requireActual('../../../services/money'), readMoney: (...a: unknown[]) => mock.money(...a) }));

const ONE = 10_000_000n;
const HASH = 'ab'.repeat(32);
/** Made when the test runs, so nothing here looks like a key. */
const account = 'G' + 'A'.repeat(55);

const token = (code: string, name = code, verified = true) => ({ key: code === 'XLM' ? 'XLM' : `${code}:${name}`, code, issuer: code === 'XLM' ? null : name, name, verified });
const pool = (id: string, a: ReturnType<typeof token>, b: ReturnType<typeof token>, over: Partial<PoolNow> = {}): PoolNow => {
  const reserves = { a: 100_000_000n * ONE, b: 197_200_000n * ONE };
  return {
    id,
    name: `${a.name} and ${b.name}`,
    pool: { id, feeBp: 30, totalShares: 140_000_000n * ONE, a: { token: a, reserve: reserves.a }, b: { token: b, reserve: reserves.b } },
    sizeUsd: 176_000_000,
    price: 1.972,
    fee: 0.003,
    mine: null,
    closed: null,
    ...over,
  } as PoolNow;
};
const XLM = token('XLM');
const USDC = token('USDC');
const BLEND = token('USDC', 'USDC (Blend test)');
const now = (over: Partial<PoolsNow> = {}): PoolsNow => ({
  network: 'testnet',
  account,
  has: { xlm: 9_000n * ONE, tokens: { [USDC.key]: 10n * ONE }, lines: [], shares: {} },
  pools: [pool('one', XLM, USDC), pool('two', BLEND, USDC, { sizeUsd: 168_000, price: 6433 }), pool('three', XLM, BLEND, { sizeUsd: 0.481, price: 0.0003317 })],
  unread: 0,
  prices: {},
  waiting: null,
  ...over,
});
/** With 1.4 shares of the first pool: 1 XLM and 1.972 USDC. */
const withMine = (over: Partial<PoolsNow> = {}) => {
  const base = now(over);
  const shares = 14_000_000n;
  return { ...base, has: base.has && { ...base.has, shares: { one: shares } }, pools: [{ ...base.pools[0], mine: { shares, amounts: { a: ONE, b: 19_720_000n }, part: 1e-8 } }, ...base.pools.slice(1)] } as PoolsNow;
};

const settle = async (times = 4) => {
  for (let i = 0; i < times; i++) await act(async () => new Promise((ok) => setTimeout(ok, 0)));
};
const drawn: Tree[] = [];
async function on(phone?: typeof SMALL): Promise<Tree> {
  const tree = draw(<Pools />, phone);
  drawn.push(tree);
  await settle();
  return tree;
}
const all = (tree: Tree) => wordsOf(tree).join(' | ');

afterEach(() => act(() => drawn.splice(0).forEach((tree) => tree.unmount())));
beforeEach(() => {
  forgetReads();
  mockNetwork = 'testnet';
  jest.clearAllMocks();
  mock.pools.mockResolvedValue(now());
  mock.money.mockResolvedValue({ network: 'testnet', account, spending: { usdc: 10n * ONE, xlm: 9_000n * ONE, there: true }, wallet: { XLM: 0n, USDC: 0n } });
  mock.settle.mockResolvedValue('not-yet');
});

describe('the words', () => {
  it('does not show the unit that the network keeps as a cent lost', () => {
    expect(bothWords({ a: 9_999_999n, b: 19_153_934n })).toBe('1.00 + 1.91');
  });
  it('does not name a long token twice', () => {
    const { pools } = now();
    expect(pools.map(priceWords)).toEqual(['1 XLM is 1.972 USDC', '1 is 6,433 USDC', '1 XLM is 0.0003317']);
  });
});

describe('the list', () => {
  it('shows the pools with what they hold, no yearly rate, and what can go wrong', async () => {
    const tree = await on();
    const words = all(tree);
    expect(words).toContain('XLM and USDC | 1 XLM is 1.972 USDC | $176M');
    expect(words).toContain('$168K');
    expect(words).toContain('$0.481');
    expect(words).toContain('What can go wrong');
    expect(words).toContain('The pool earns 0.30% of each swap.');
    expect(words).not.toMatch(/a year|APY|APR/);
    expect(words).not.toContain('Yours');
    expect(byId(tree, 'take-out')).toBeUndefined();
  });

  it('shows what is yours first, with its way out', async () => {
    mock.pools.mockResolvedValue(withMine());
    const tree = await on();
    expect(all(tree)).toContain('Yours, XLM and USDC | 1.00 + 1.97 | Take out');
    expect(byLabel(tree, 'Yours: 1.00 XLM and 1.97 USDC')).toBeDefined();
  });

  it('says what it could not read, and never as nothing', async () => {
    mock.pools.mockResolvedValue(now({ has: undefined, unread: 2 }));
    const words = all(await on());
    expect(words).toContain('Your spending account could not be read just now, so what is yours is not shown.');
    expect(words).toContain('2 more pools could not be read just now.');
    forgetReads();
    mock.pools.mockRejectedValue(new Error('Network request failed'));
    const other = await on();
    expect(all(other)).toContain('Try again');
    expect(all(other)).not.toContain('$');
    expect(byId(other, 'put-in')!.props.accessibilityState.disabled).toBe(true);
  });

  it('on real money the way in is a sentence and the way out stays', async () => {
    mockNetwork = 'mainnet';
    const why = 'Putting money into a pool is not open in the app on mainnet yet. You can still take out what is yours.';
    const mine = withMine({ network: 'mainnet' });
    mock.pools.mockResolvedValue({ ...mine, pools: mine.pools.map((p) => ({ ...p, closed: why })) });
    const tree = await on();
    expect(all(tree)).toContain(why);
    expect(byId(tree, 'put-in')).toBeUndefined();
    press(tree, 'take-out');
    expect(byId(tree, 'take-out-now')!.props.accessibilityState.disabled).toBe(false);
  });
});

describe('putting in', () => {
  it('types one amount, takes the other from the pool, and puts in what was shown', async () => {
    mock.put.mockImplementation(async (_quote, told) => {
      const ended = { is: 'sent', network: 'testnet', hash: HASH, link: 'https://stellar.expert/x', value: undefined };
      mock.pools.mockResolvedValue(withMine());
      told(ended);
      return ended;
    });
    const tree = await on();
    press(tree, 'put-in');
    expect(byLabel(tree, '1.972 USDC. Type this one instead')).toBeDefined();
    press(tree, 'key-2');
    expect(byLabel(tree, '2 XLM. This one is typed')).toBeDefined();
    expect(byLabel(tree, '3.944 USDC. Type this one instead')).toBeDefined();
    expect(all(tree)).toContain('The first time in a pool locks');
    press(tree, 'put-in-now');
    await settle();
    expect(mock.put).toHaveBeenCalledTimes(1);
    expect(mock.put.mock.calls[0][0].most).toEqual({ a: 2n * ONE, b: 39_440_000n });
    expect(all(tree)).toContain('It is in the pool');
    expect(all(tree)).toContain('2.00 + 3.94');
    expect(byId(tree, 'ledger-link')).toBeDefined();
    press(tree, 'pool-done');
    await settle();
    expect(all(tree)).toContain('Yours, XLM and USDC');
  });

  it('can be typed from the other side', async () => {
    const tree = await on();
    press(tree, 'put-in');
    press(tree, 'side-b');
    press(tree, 'key-4');
    expect(byLabel(tree, '4 USDC. This one is typed')).toBeDefined();
    expect(byLabel(tree, '2.0284 XLM. Type this one instead')).toBeDefined();
  });

  it('says why it cannot go in, and offers the money that is missing', async () => {
    const poor = now({ has: { xlm: 9_000n * ONE, tokens: {}, lines: [], shares: {} } });
    mock.pools.mockResolvedValue(poor);
    const tree = await on();
    press(tree, 'put-in');
    press(tree, 'key-1');
    expect(all(tree)).toContain('Your spending account has no USDC.');
    expect(byId(tree, 'put-in-now')!.props.accessibilityState.disabled).toBe(true);
    mock.usdc.mockResolvedValue({ is: 'sent' });
    press(tree, 'pool-usdc');
    await settle();
    expect(mock.usdc).toHaveBeenCalledTimes(1);

    mock.money.mockResolvedValue({ network: 'testnet', account, spending: { usdc: null, xlm: 1n, there: true }, wallet: { XLM: 0n, USDC: 15n * ONE } });
    const other = await on();
    press(other, 'put-in');
    press(other, 'move-USDC');
    expect(all(other)).toContain('Move 15.00 USDC?');
  });

  it('says why a pool is closed instead of offering it', async () => {
    const base = now();
    const why = 'This pool’s price is far from the market’s.';
    mock.pools.mockResolvedValue({ ...base, pools: [base.pools[0], { ...base.pools[1], closed: why }] });
    const tree = await on();
    press(tree, 'pool-1');
    expect(all(tree)).toContain(why);
    expect(byId(tree, 'put-in-now')).toBeUndefined();
  });
});

describe('taking out', () => {
  it('takes a part or all, and says what came back', async () => {
    mock.pools.mockResolvedValue(withMine());
    mock.out.mockImplementation(async (_quote, told) => {
      const ended = { is: 'sent', network: 'testnet', hash: HASH, link: 'https://stellar.expert/x', value: undefined };
      mock.pools.mockResolvedValue(now());
      told(ended);
      return ended;
    });
    const tree = await on();
    press(tree, 'take-out');
    expect(byLabel(tree, 'You get about: 1.00 XLM and 1.97 USDC')).toBeDefined();
    press(tree, 'part-50%');
    expect(byLabel(tree, 'You get about: 0.50 XLM and 0.98 USDC')).toBeDefined();
    press(tree, 'part-All');
    press(tree, 'take-out-now');
    await settle();
    expect(mock.out.mock.calls[0][0]).toMatchObject({ shares: 'all' });
    expect(all(tree)).toContain('It is back');
    expect(all(tree)).toContain('It is in your spending account, ready to use.');
  });

  it('a refusal keeps the sheet and says why', async () => {
    mock.pools.mockResolvedValue(withMine());
    mock.out.mockImplementation(async (_quote, told) => {
      const ended = { is: 'refused', message: 'The price moved. Nothing was taken out.' };
      told(ended);
      return ended;
    });
    const tree = await on();
    press(tree, 'take-out');
    press(tree, 'take-out-now');
    await settle();
    expect(all(tree)).toContain('The price moved. Nothing was taken out.');
    expect(byId(tree, 'take-out-now')!.props.accessibilityState.disabled).toBe(false);
  });
});

it('while the last one is not known, nothing else can be sent', async () => {
  mock.pools.mockResolvedValue(withMine({ waiting: { hash: HASH, validUntil: 9_999_999_999, what: 'put-in', pool: 'XLM and USDC' } }));
  const tree = await on();
  expect(all(tree)).toContain('Stellar has not answered yet.');
  expect(byId(tree, 'put-in')!.props.accessibilityState.disabled).toBe(true);
  expect(byId(tree, 'take-out')!.props.accessibilityState.disabled).toBe(true);
  expect(mock.settle).toHaveBeenCalled();
});

it('is whole on a small phone', async () => {
  mock.pools.mockResolvedValue(withMine());
  expect(all(await on(SMALL))).toContain('Take out');
});
