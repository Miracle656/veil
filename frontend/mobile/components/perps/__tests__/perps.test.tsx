import { act, byId, byLabel, draw, press, SMALL, wordsOf, type Tree } from '../../kit/testing';

import { StyleSheet } from 'react-native';

import type { MarketNow, PositionNow, Trader } from '../../../services/perps';
import { forgetReads } from '../../../services/lastRead';
import { Perps } from '../Perps';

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
jest.mock('../../WalletProvider', () => ({ useWallet: () => ({ wallet: { deploy: jest.fn() } }) }));
jest.mock('../../../services/OnNetwork', () => ({ OnNetwork: ({ children }: { children: (network: string) => unknown }) => children(mockNetwork) }));

const mock = {
  markets: jest.fn(),
  trader: jest.fn(),
  money: jest.fn(),
  chart: jest.fn(),
  guard: jest.fn(),
  open: jest.fn(),
  close: jest.fn(),
  usdc: jest.fn(),
  settle: jest.fn(),
};
jest.mock('../../../services/perps', () => ({
  ...jest.requireActual('../../../services/perps'),
  readMarkets: (...a: unknown[]) => mock.markets(...a),
  readTrader: (...a: unknown[]) => mock.trader(...a),
  readChart: (...a: unknown[]) => mock.chart(...a),
  readGuard: (...a: unknown[]) => mock.guard(...a),
  openPosition: (...a: unknown[]) => mock.open(...a),
  closePosition: (...a: unknown[]) => mock.close(...a),
  getUsdcForPerps: (...a: unknown[]) => mock.usdc(...a),
  settleTrade: (...a: unknown[]) => mock.settle(...a),
}));
jest.mock('../../../services/money', () => ({ ...jest.requireActual('../../../services/money'), readMoney: (...a: unknown[]) => mock.money(...a) }));

const { PERPS_MARKETS } = jest.requireActual('../../../services/perps') as typeof import('../../../services/perps');
const USDC = 10_000_000n;
const HASH = 'ab'.repeat(32);
/** Test ids are made when the test runs, so nothing here looks like a key. */
const account = 'G' + 'A'.repeat(55);

const PRICES = ['0.12061', '112004.50', '4012.10'];
const units = (price: string) => BigInt(Math.round(Number(price) * 1e5)) * 1_000_000_000n;
const market = (i: number, over: { price?: null; why?: string } = {}): MarketNow => ({
  info: PERPS_MARKETS[i],
  pair: `${PERPS_MARKETS[i].code}-USD`,
  why: over.why ?? null,
  price: over.price === null || over.why ? null : PRICES[i],
  change: 6.158,
  maxLeverage: 10,
  room: 1000n * USDC,
  market: over.why
    ? null
    : ({
        price: over.price === null ? null : units(PRICES[i]),
        pool: 1000n * USDC,
        reserved: 0n,
        config: { maxLeverage: 10, feeBps: 10n, holdBpsPerDay: 3n, maintBps: 100n, liqFeeBps: 50n, minCollateral: USDC, maxPositions: 5 },
      } as unknown as MarketNow['market']),
});
const position = (pnl: bigint | null): PositionNow => ({
  info: PERPS_MARKETS[0],
  pair: 'XLM-USD',
  id: 7n,
  side: 'long',
  leverage: 5,
  position: { id: 7n, owner: account, long: true, collateral: 49_750_000n, size: 250_000_000n, entryPrice: units('0.12012'), openedAt: 1 },
  quote: pnl === null ? null : ({ pnl, holdFee: 0n, closeFee: 250_000n, equity: 49_750_000n + pnl - 250_000n, liquidatable: false } as unknown as PositionNow['quote']),
});
const trader = (over: Partial<Trader> = {}): Trader => ({ network: 'testnet', account, usdc: 10n * USDC, xlm: 9_000n * USDC, positions: [], unread: [], waiting: null, ...over });

const settle = async (times = 4) => {
  for (let i = 0; i < times; i++) await act(async () => new Promise((ok) => setTimeout(ok, 0)));
};
/** The screen, with the room that a phone gives the picture. */
const drawn: Tree[] = [];
async function on(phone?: typeof SMALL): Promise<Tree> {
  const tree = draw(<Perps />, phone);
  drawn.push(tree);
  await settle();
  act(() => {
    tree.root.findAll((n) => typeof n.type === 'string' && typeof n.props.onLayout === 'function' && n.props.style?.[1]?.minHeight >= 236).forEach((n) => n.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 412, height: 400 } } }));
  });
  return tree;
}
const all = (tree: Tree) => wordsOf(tree).join(' | ');

afterEach(() => act(() => drawn.splice(0).forEach((tree) => tree.unmount())));
beforeEach(() => {
  forgetReads();
  mockNetwork = 'testnet';
  jest.clearAllMocks();
  mock.markets.mockResolvedValue([market(0), market(1), market(2)]);
  mock.trader.mockResolvedValue(trader());
  mock.money.mockResolvedValue({ network: 'testnet', account, spending: { usdc: 10n * USDC, xlm: 1n, there: true }, wallet: { XLM: 0n, USDC: 0n } });
  mock.chart.mockResolvedValue([{ time: 1_000, average: 0.115 }, { time: 2_000, average: 0.118 }, { time: 3_000, average: 0.12 }]);
  mock.settle.mockResolvedValue('not-yet');
});

describe('a ticket', () => {
  it('says the price, where the money is gone, and what it costs', async () => {
    const tree = await on();
    const words = all(tree);
    expect(words).toContain('$0.12061');
    expect(words).toContain('+6.16% in 24 hours');
    expect(words).toContain('Last 2 days');
    expect(words).toContain('If XLM falls to this, you lose your 5 USDC');
    expect(words).toContain('$0.09794');
    expect(words).toContain('18.8% below now');
    expect(words).toContain('0.025 USDC');
    expect(words).toContain('0.0075');
    expect(words).toContain('Open 5x long');
    expect(words).toContain('Test money');
    expect(byId(tree, 'picture')!.props.accessibilityLabel).toBe('XLM over the last 2 days, now $0.12061, +6.16% in 24 hours. You lose your money when it falls to $0.09794.');
  });

  it('turns round for a short, and says when the edge is out of the picture', async () => {
    const tree = await on();
    press(tree, 'side-Short');
    expect(all(tree)).toContain('If XLM rises to this, you lose your 5 USDC');
    expect(all(tree)).toContain('Open 5x short');
    press(tree, 'leverage-2x');
    expect(all(tree)).toMatch(/↑ 48\.\d% higher, far\nabove this chart/);
    press(tree, 'side-Long');
    expect(all(tree)).toMatch(/48\.\d% lower, far\nbelow this chart ↓/);
  });

  it('goes up and down by one, never under one and never over what there is', async () => {
    mock.trader.mockResolvedValue(trader({ usdc: 7n * USDC + 1n }));
    const tree = await on();
    press(tree, 'more');
    press(tree, 'more');
    expect(byLabel(tree, '7 USDC goes in. Type another amount')).toBeDefined();
    expect(byId(tree, 'more')!.props.accessibilityState.disabled).toBe(true);
    for (let i = 0; i < 9; i++) press(tree, 'less');
    expect(byLabel(tree, '1 USDC goes in. Type another amount')).toBeDefined();
  });

  it('opens what was shown, once, and shows it when it was read', async () => {
    mock.open.mockImplementation(async (_quote, told) => {
      told({ is: 'passkey' });
      const ended = { is: 'sent', network: 'testnet', hash: HASH, link: null, value: { id: 7n } };
      mock.trader.mockResolvedValue(trader({ usdc: 5n * USDC, positions: [position(1_000_000n)] }));
      told(ended);
      return ended;
    });
    const tree = await on();
    press(tree, 'open');
    await settle(8);
    expect(mock.open).toHaveBeenCalledTimes(1);
    expect(mock.open.mock.calls[0][0]).toMatchObject({ account, side: 'long', leverage: 5, margin: 5n * USDC });
    expect(all(tree)).toContain('+0.10 USDC');
    expect(all(tree)).toContain('Your 5x long, from $0.12012');
    expect(all(tree)).toContain('Your 5x long is open, with 5 USDC.');
  });

  it('says a refusal in the words of the service, and keeps the ticket', async () => {
    mock.open.mockImplementation(async (_quote, told) => {
      const ended = { is: 'refused', message: 'The price moved too far. Nothing moved.' };
      told(ended);
      return ended;
    });
    const tree = await on();
    press(tree, 'open');
    await settle();
    expect(all(tree)).toContain('The price moved too far. Nothing moved.');
    expect(byId(tree, 'open')!.props.accessibilityState.disabled).toBe(false);
    press(tree, 'leverage-3x');
    expect(all(tree)).not.toContain('The price moved too far.');
  });
});

describe('the picture of the market', () => {
  const inside = (tree: Tree) => byId(tree, 'picture')! as unknown as { findAll: Tree['root']['findAll'] };
  const flat = (style: unknown) => StyleSheet.flatten(style as never) as Record<string, any>;
  const said = (tree: Tree) => wordsOf({ ...tree, root: inside(tree) } as Tree).join(' | ');
  const line = (tree: Tree) => inside(tree).findAll((n) => n.type === 'RNSVGPath').length > 0;
  const ring = (tree: Tree) => inside(tree).findAll((n) => n.type === 'View' && flat(n.props.style)?.width === 16 && flat(n.props.style)?.borderRadius === 8).length > 0;
  /** The line and its ring lie in a window that opens from the left: how far each window still has to go. */
  const still = (tree: Tree) => inside(tree).findAll((n) => n.type === 'View' && flat(n.props.style)?.overflow === 'hidden' && flat(n.props.style)?.transform?.[0]?.translateX !== undefined).map((n) => flat(n.props.style).transform[0].translateX as number);
  const never = () => new Promise(() => undefined);

  it('has its line in the first frame when it was read a moment ago', async () => {
    await on();
    act(() => drawn.splice(0).forEach((tree) => tree.unmount()));
    mock.chart.mockImplementation(never);
    mock.markets.mockImplementation(never);
    const tree = draw(<Perps />);
    drawn.push(tree);
    expect(said(tree)).toContain('$0.12061');
    expect(line(tree)).toBe(true);
    expect(ring(tree)).toBe(true);
    expect(still(tree)).toEqual([0, 0]);
  });

  it.each(['the prices of the line', 'the price now'])('is quiet until all of it is read: %s last', async (last) => {
    let give = () => {};
    const slow = last === 'the price now' ? mock.markets : mock.chart;
    const value = await slow();
    slow.mockImplementation(() => new Promise((resolve) => { give = () => resolve(value); }));
    const tree = await on();
    expect(said(tree)).toBe('5x | 5x');
    expect([line(tree), ring(tree)]).toEqual([false, false]);
    if (last !== 'the price now') expect(all(tree)).toContain('$0.09794');
    await act(async () => give());
    await settle();
    expect(said(tree)).toContain('$0.12061');
    expect([line(tree), ring(tree)]).toEqual([true, true]);
  });

  it('shows the price without a ring when the line could not be read, or takes too long', async () => {
    mock.chart.mockRejectedValue(new Error('Network request failed'));
    const tree = await on();
    expect(said(tree)).toContain('$0.12061');
    expect([line(tree), ring(tree)]).toEqual([false, false]);

    forgetReads();
    mock.chart.mockImplementation(never);
    const slow = await on();
    expect(said(slow)).toBe('5x | 5x');
    await act(async () => new Promise((ok) => setTimeout(ok, 3_100)));
    expect(said(slow)).toContain('$0.12061');
    expect([line(slow), ring(slow)]).toEqual([false, false]);
  });

  it('keeps the price while another time is read, and never shows the line of another market', async () => {
    const tree = await on();
    mock.chart.mockImplementation(never);
    press(tree, 'period');
    press(tree, 'period-3600000');
    await settle();
    expect(said(tree)).toContain('$0.12061');
    expect([line(tree), ring(tree)]).toEqual([false, false]);
    press(tree, 'market');
    press(tree, 'market-btc');
    await settle();
    expect(said(tree)).toBe('5x | 5x');
    expect([line(tree), ring(tree)]).toEqual([false, false]);
  });
});

describe('what cannot be done', () => {
  it('without a price nothing opens, and the guard says why', async () => {
    mock.markets.mockResolvedValue([market(0, { price: null }), market(1), market(2)]);
    mock.guard.mockResolvedValue({
      verdict: 'FeedsDisagree',
      price: null,
      readings: [
        { source: 'Reflector', state: 'Fresh', price: units('0.12061'), time: 1 },
        { source: 'RedStone', state: 'Stale', price: units('0.11'), time: 1 },
        { source: 'Chainlink', state: 'Missing', price: null, time: null },
      ],
    });
    const tree = await on();
    const words = all(tree);
    expect(words).toContain('No price now');
    expect(words).toContain('The oracles disagree, so nothing trades until they agree again.');
    expect(byLabel(tree, 'RedStone: Too old')).toBeDefined();
    expect(byLabel(tree, 'Chainlink: No answer')).toBeDefined();
    expect(words).toContain('The price guard has no agreed price for this market right now');
    expect(byId(tree, 'open')!.props.accessibilityState.disabled).toBe(true);
    expect(words).not.toContain('you lose your');
    expect(words).not.toMatch(/\$0\.09/);
  });

  it('says that a market could not be read, and shows no figure of it', async () => {
    mock.markets.mockResolvedValue([market(0, { why: 'Stellar did not answer just now.' }), market(1), market(2)]);
    const tree = await on();
    expect(all(tree)).toContain('Stellar did not answer just now.');
    expect(all(tree)).not.toContain('$0');
    expect(byId(tree, 'open')!.props.accessibilityState.disabled).toBe(true);
  });

  it('gets test USDC first when there is none, and moves it when the wallet has some', async () => {
    mock.trader.mockResolvedValue(trader({ usdc: null }));
    mock.usdc.mockImplementation(async (_ticket, told) => {
      const ended = { is: 'sent', network: 'testnet', hash: HASH, link: null, value: { usdc: '10' } };
      mock.trader.mockResolvedValue(trader());
      told(ended);
      return ended;
    });
    const tree = await on();
    expect(byId(tree, 'open')).toBeUndefined();
    press(tree, 'get-usdc');
    await settle(8);
    expect(mock.usdc).toHaveBeenCalledTimes(1);
    expect(all(tree)).toContain('Open 5x long');

    mock.trader.mockResolvedValue(trader({ usdc: null }));
    mock.money.mockResolvedValue({ network: 'testnet', account, spending: { usdc: null, xlm: 1n, there: true }, wallet: { XLM: 0n, USDC: 15n * USDC } });
    const other = await on();
    press(other, 'move-first');
    expect(all(other)).toContain('Move 15.00 USDC?');
  });

  it('asks for test money when the account is empty', async () => {
    mock.trader.mockResolvedValue(trader({ usdc: null, xlm: 0n }));
    expect(all(await on())).toContain('Get test money');
  });

  it('says what more is in the wallet', async () => {
    mock.money.mockResolvedValue({ network: 'testnet', account, spending: { usdc: 10n * USDC, xlm: 1n, there: true }, wallet: { XLM: 0n, USDC: 15n * USDC } });
    const tree = await on();
    expect(byLabel(tree, '15.00 USDC more is in your wallet. Move it')).toBeDefined();
  });

  it('is closed with real money, in a sentence and with nothing to press', async () => {
    mockNetwork = 'mainnet';
    const tree = await on();
    expect(all(tree)).toContain('Perps work with test money only.');
    expect(mock.markets).not.toHaveBeenCalled();
    expect(byId(tree, 'open')).toBeUndefined();
  });

  it('sends nothing while the last one is not known, asks until it is, and says it', async () => {
    mock.trader.mockResolvedValue(trader({ waiting: { hash: HASH, until: null, what: 'Open a 5x long on XLM-USD' } }));
    mock.settle.mockResolvedValue('not-yet');
    const tree = await on();
    expect(all(tree)).toContain('Not known yet');
    expect(all(tree)).toContain('Stellar has not answered yet, so it may still go through.');
    expect(byId(tree, 'ledger-link')).toBeDefined();
    press(tree, 'open');
    expect(mock.open).not.toHaveBeenCalled();
    expect(mock.settle).toHaveBeenCalled();

    mock.settle.mockResolvedValue('went-through');
    mock.trader.mockResolvedValue(trader({ waiting: { hash: 'cd'.repeat(32), until: null, what: 'Open a 5x long on XLM-USD' } }));
    const other = await on();
    mock.trader.mockResolvedValue(trader());
    await settle(8);
    expect(all(other)).toContain('It went through.');
  });
});

it('test money that may still come cannot be asked for twice', async () => {
  mock.trader.mockResolvedValue(trader({ usdc: null }));
  mock.usdc.mockImplementation(async (_ticket, told) => {
    const ended = { is: 'unknown', network: 'testnet', hash: HASH, link: 'https://stellar.expert/x', until: Date.now() / 1000 + 60, message: 'It may still go through.' };
    told(ended);
    return ended;
  });
  const tree = await on();
  press(tree, 'get-usdc');
  await settle(8);
  expect(all(tree)).toContain('It may still go through.');
  press(tree, 'get-usdc');
  expect(mock.usdc).toHaveBeenCalledTimes(1);
  expect(mock.settle).not.toHaveBeenCalled();
});

describe('an open position', () => {
  it('asks before it closes, with the sums, and says what came back', async () => {
    mock.trader.mockResolvedValue(trader({ positions: [position(1_000_000n)] }));
    mock.close.mockImplementation(async (_held, _ticket, told) => {
      const ended = { is: 'sent', network: 'testnet', hash: HASH, link: 'https://stellar.expert/x', value: { paid: 50_500_000n } };
      mock.trader.mockResolvedValue(trader());
      told(ended);
      return ended;
    });
    const tree = await on();
    press(tree, 'close-it');
    expect(byLabel(tree, 'Your 5x long: +0.10 USDC')).toBeDefined();
    expect(byLabel(tree, 'Fees to open, hold and close: 0.05 USDC')).toBeDefined();
    expect(byLabel(tree, 'You get back about: 5.05 USDC')).toBeDefined();
    press(tree, 'close');
    await settle(8);
    expect(mock.close.mock.calls[0][0]).toMatchObject({ id: 7n });
    const words = all(tree);
    expect(words).toContain('It is closed');
    expect(words).toContain('It is back in your spending account, ready to use. You put in 5 USDC and gained 0.05, fees included.');
    expect(byId(tree, 'ledger-link')).toBeDefined();
    press(tree, 'closed-done');
    await settle();
    expect(byId(tree, 'close-it')).toBeUndefined();
  });

  it('cannot be closed without a price, and says so instead of offering it', async () => {
    mock.trader.mockResolvedValue(trader({ positions: [position(null)] }));
    const tree = await on();
    expect(byId(tree, 'close-it')).toBeUndefined();
    expect(all(tree)).toContain('There is no price now, so it cannot be closed yet.');
  });

  it('says which positions could not be read', async () => {
    mock.trader.mockResolvedValue(trader({ unread: ['BTC-USD'] }));
    expect(all(await on())).toContain('Your BTC-USD positions could not be read just now.');
  });
});

describe('the sheets', () => {
  it('changes the market', async () => {
    const tree = await on();
    press(tree, 'market');
    press(tree, 'market-btc');
    await settle();
    expect(all(tree)).toContain('$112,004.50');
    expect(all(tree)).toContain('If BTC falls to this');
  });

  it('changes how far back', async () => {
    const tree = await on();
    press(tree, 'period');
    press(tree, 'period-3600000');
    await settle();
    expect(mock.chart).toHaveBeenLastCalledWith(PERPS_MARKETS[0], 3_600_000);
    expect(all(tree)).toContain('Last 8 days');
  });

  it('takes a typed amount, and says why one cannot go in', async () => {
    const tree = await on();
    press(tree, 'amount');
    press(tree, 'key-2');
    press(tree, 'key-.');
    press(tree, 'key-5');
    press(tree, 'use-amount');
    await settle();
    expect(byLabel(tree, '2.5 USDC goes in. Type another amount')).toBeDefined();
    press(tree, 'amount');
    press(tree, 'key-9');
    press(tree, 'key-9');
    expect(all(tree)).toContain('Your spending account has 10.00 USDC.');
    expect(byId(tree, 'use-amount')!.props.accessibilityState.disabled).toBe(true);
  });
});

it('keeps every target 48 high on a small phone', async () => {
  const tree = await on(SMALL);
  for (const id of ['market', 'less', 'more', 'amount', 'period', 'open']) {
    const { height, minHeight } = StyleSheet.flatten(byId(tree, id)!.props.style) as { height?: number; minHeight?: number };
    expect(height ?? minHeight).toBeGreaterThanOrEqual(48);
  }
});
